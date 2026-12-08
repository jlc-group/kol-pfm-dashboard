import { useEffect, useId, useState, useRef } from 'react';
import ProductMultiSelect from '../components/ProductMultiSelect.jsx';
import AgencyReports from '../components/AgencyReports.jsx';
import ChatDock from '../components/ChatDock.jsx';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import Icon from '../components/Icon.jsx';
import Avatar from '../components/Avatar.jsx';
import OnProcessTable from '../components/OnProcessTable.jsx';
import StageCards from '../components/StageCards.jsx';
import ProductChips, { ProductSummary } from '../components/ProductChips.jsx';
import GroupNeedHead, { groupClipNeed } from '../components/GroupNeedHead.jsx';
import { productLabel } from '../data/products.js';
import {
    groupPlatforms, agencyGroupPlatforms, allocsInScope, contentTypesOf, mediaFor, cartFor, cartOverride,
    tiersOf, productsFor, quotaOf, contentCells, cellKeyOf, cellKey, productKolProgress, conceptOneLine
} from '../data/adGroups.js';
import CartTag from '../components/CartTag.jsx';
import { accountLinkProblem, accountLinkPlaceholder, normalizeAccountLink, rowWithAccountLink, platformOfUrl,
    entryLinkProblem, entryLinkShort, entryRowWithLink, entryAccountName, nameFromLink } from '../data/talentSocials.js';
import { collapseByPerson, countPeople } from '../data/clips.js';
import { NO_GROUP, normalizeGroupSel, groupFilterOptions } from '../data/groupFilter.js';
import ProductFilter from '../components/ProductFilter.jsx';
import { knownProductCodes, matchProducts, productFilterOptions, pickProduct } from '../data/productFilter.js';
import { tabBadges, markSeen, seedDraftsSeen } from '../utils/tabUpdates.js';
import { useAuth } from '../auth/AuthContext.jsx';
import ChangePasswordModal from '../components/ChangePasswordModal.jsx';
import { ROLE_LABEL } from '../data/brands.js';

// ค่าที่เก็บเป็นสตริงคั่นด้วย , (เช่น content_format) → แยกเป็นรายตัว
const splitCsv = v => (v ? String(v).split(',').map(x => x.trim()).filter(Boolean) : []);

const PLATFORMS = ['TikTok', 'Instagram', 'Facebook', 'Lemon8', 'YouTube', 'X'];
const TIERS = ['Nano 1k - 10k', 'Micro 10k - 100k', 'Macro 100k - 1M', 'Mega 1M+'];
const STATUS = {
    submitted: { label: 'รอคัดเลือก', cls: 'pay-wait' },
    confirmed: { label: 'คัดเลือกแล้ว ✓', cls: 'pay-done' },
    rejected: { label: 'ไม่ถูกเลือก', cls: 'pay-pending' }
};
const fmtNum = n => {
    const v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
    if (v >= 1000) return (v / 1000).toFixed(1) + 'K';
    return String(v);
};
const emptyEntry = () => ({ account_name: '', platform: '', tier: '', product: '', agency: '', link_account: '', saving: false });

// เลือก Product ได้หลายอันต่อ KOL 1 คน — เก็บค่าเป็นสตริงคั่นคอมมา, มีตัวเลือก "เลือกทุก Product"
// ใช้ native <select> (ไม่โดน overflow ของตารางบัง) + ชิปสินค้าที่เลือกไว้ (ลบได้)

// modal แก้ไขข้อมูล KOL ที่ส่งไปแล้ว
// platformsFor(g) = Platform ที่ลิงก์นี้รับผิดชอบในกลุ่ม g (30 พ.ย. 2026) — ไม่ส่งมา = ทุก Platform ของกลุ่มแบบเดิม
function EditSubmissionModal({ token, sub, groups = [], products = [], onClose, onSaved, agencyName, platformsFor = groupPlatforms }) {
    // ไม่มีช่องค่าตัวแล้ว — ทีมเป็นคนกรอกค่าตัวที่หน้าแคมเปญ (ProjectDetail) ทางเดียว
    // body ที่ส่งไปจึงไม่มี budget เลย เอเจนซี่แจ้งเรทที่เสนอผ่านแชท หรือช่อง "หมายเหตุถึงทีม" แทน
    const [f, setF] = useState({
        account_name: sub.account_name || '', platform: sub.platform || 'TikTok',
        content_type: sub.content_type || '', tier: sub.tier || '',
        followers: sub.followers ?? '', product: sub.product || '', agency: sub.agency || '',
        link_account: sub.link_account || ''
    });
    // กลุ่มที่ KOL คนนี้สังกัด — ใช้จำกัดตัวเลือก Content Type / Tier ให้ตรงกับที่กลุ่มเปิดรับ
    const grp = groups.find(x => x.key === sub.group_key) || null;
    const ctOpts = grp ? contentTypesOf(grp, f.platform) : [];
    const tierOpts = grp ? tiersOf(grp, f.platform, f.content_type) : [];
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const up = (k, v) => setF(s => ({ ...s, [k]: v }));
    // ลิงก์ช่องต้องตรง Platform (18 พ.ย. 2026) — บล็อกเมื่อแก้ลิงก์หรือเปลี่ยน Platform (ลิงก์เดิมที่ไม่ได้แตะ ขึ้นเตือนอย่างเดียว)
    const linkProblem = accountLinkProblem(f.platform, f.link_account);
    const linkBlock = !!linkProblem && (String(f.link_account || '').trim() !== String(sub.link_account || '').trim() || f.platform !== (sub.platform || 'TikTok'));

    async function submit(e) {
        e.preventDefault();
        if (!f.account_name.trim()) { setError('กรุณากรอกชื่อ Account'); return; }
        if (linkBlock) { setError('Link Account: ' + linkProblem); return; }
        setError(''); setSaving(true);
        try {
            await api(`/agency/${token}/submissions/${sub.id}`, {
                method: 'PUT',
                body: {
                    account_name: f.account_name.trim(), platform: f.platform,
                    content_type: f.content_type || null, tier: f.tier || null,
                    followers: Number(f.followers) || 0,
                    product: f.product || null, agency: agencyName || f.agency || null,
                    link_account: normalizeAccountLink(f.link_account) || null
                }
            });
            onSaved();
        } catch (err) { setError(err.message); }
        finally { setSaving(false); }
    }

    return (
        <div className="modal-backdrop" onClick={onClose}>
            <div className="modal" onClick={e => e.stopPropagation()}>
                <div className="modal-head"><h3>แก้ไขข้อมูล KOL</h3><button className="modal-x" onClick={onClose}>×</button></div>
                {error && <div className="alert-error">{error}</div>}
                <form onSubmit={submit}>
                    <div className="field">
                        <label>ชื่อ Account *</label>
                        <input value={f.account_name} onChange={e => up('account_name', e.target.value)} placeholder="เช่น @username" required autoFocus />
                    </div>
                    <div className="field-row">
                        <div className="field">
                            <label>Platform</label>
                            <select value={f.platform}
                                onChange={e => { const p = e.target.value; setF(st => rowWithAccountLink({ ...st, platform: p, content_type: '', tier: '' }, p, st.link_account)); }}>
                                {/* ค่าปัจจุบันที่ไม่อยู่ในตัวเลือกของกลุ่มแล้ว (แถวเก่า / Platform ที่ถูกเอาออกจากกลุ่ม) ยังต้องเห็นและเปลี่ยนได้ */}
                                {(() => {
                                    const opts = grp ? platformsFor(grp) : PLATFORMS;
                                    return (f.platform && !opts.includes(f.platform) ? [f.platform, ...opts] : opts).map(p => <option key={p} value={p}>{p}</option>);
                                })()}
                            </select>
                        </div>
                        <div className="field">
                            <label>ยอดฟอล</label>
                            <input type="number" min="0" value={f.followers} onChange={e => up('followers', e.target.value)} placeholder="เช่น 25000" />
                        </div>
                    </div>
                    {/* ระบุ Content Type / Tier ย้อนหลังได้ สำหรับรายชื่อที่ส่งมาก่อนมีการแยกช่อง */}
                    {ctOpts.length > 0 && (
                        <div className="field-row">
                            <div className="field">
                                <label>Content Type</label>
                                <select value={f.content_type}
                                    onChange={e => setF(st => ({ ...st, content_type: e.target.value, tier: '' }))}>
                                    <option value="">— ยังไม่ระบุ —</option>
                                    {ctOpts.map(c => <option key={c} value={c}>{c}</option>)}
                                </select>
                            </div>
                            <div className="field">
                                <label>Tier</label>
                                <select value={f.tier} disabled={tierOpts.length === 0}
                                    onChange={e => up('tier', e.target.value)}>
                                    <option value="">{tierOpts.length ? '— ยังไม่ระบุ —' : '— ไม่ได้ระบุ Tier —'}</option>
                                    {tierOpts.map(t => <option key={t} value={t}>{t}</option>)}
                                </select>
                            </div>
                        </div>
                    )}
                    <div className="field">
                        <label>Product</label>
                        {products.length > 0 ? (
                            <ProductMultiSelect value={f.product} options={products} onChange={v => up('product', v)} />
                        ) : <input value={f.product} onChange={e => up('product', e.target.value)} placeholder="สินค้า" />}
                    </div>
                    <div className="field">
                        <label>KOL Contact</label>
                        {agencyName
                            ? <input value={agencyName} readOnly className="agency-locked" title="ชื่อเอเจนซี่ (จากลิงก์)" />
                            : <input value={f.agency} onChange={e => up('agency', e.target.value)} placeholder="KOL Contact" />}
                    </div>
                    <div className="field">
                        <label>Link Account</label>
                        {/* ใส่ลิงก์ช่องแล้วชื่อ Account ขึ้นให้เอง (ช่องชื่อว่าง / ชื่อที่ระบบเติมไว้) */}
                        <input type="url" value={f.link_account} onChange={e => { const v = e.target.value; setF(st => rowWithAccountLink(st, st.platform, v)); }}
                            placeholder={accountLinkPlaceholder(f.platform)} className={linkProblem ? 'link-bad' : undefined} aria-invalid={linkProblem ? true : undefined}
                            aria-describedby={linkProblem ? 'esm-link-warn' : undefined} />
                        {linkProblem && <small className="atr-link-warn" id="esm-link-warn" role="alert">⚠ {linkProblem}{linkBlock ? '' : ' (ลิงก์เดิม — แก้ช่องอื่นได้ตามปกติ)'}</small>}
                    </div>
                    <div className="modal-actions">
                        <button type="button" className="btn-ghost" onClick={onClose}>ยกเลิก</button>
                        <button type="submit" className="btn-primary" disabled={saving || linkBlock}>{saving ? 'กำลังบันทึก...' : 'บันทึก'}</button>
                    </div>
                </form>
            </div>
        </div>
    );
}

// รายการ submission 1 อัน (ใช้ในลิสต์ของกลุ่ม/ไม่ระบุกลุ่ม)
// แถวที่บันทึกแล้ว — แสดงในตารางเดิม (ล็อกอ่านอย่างเดียว) ไม่เด้งไปลิสต์ด้านล่าง
function SavedGridRow({ s, n, group, agencyName, boxType = null, showMeta = false, onEdit, onDelete, onNote }) {
    // อยู่ในกล่องไหนก็เป็น Content Type นั้น — แถวเก่าที่ยังไม่ระบุจึงขึ้นตามกล่องได้เลย
    const ctype = s.content_type || boxType || null;
    // Style (content_format) ไม่ได้เก็บในแถว — อ่านจากที่ตั้งไว้ในกลุ่มตาม Platform + Content Type
    const fmt = mediaFor(group, s.platform, ctype).content_format;
    const st = STATUS[s.status] || STATUS.submitted;
    const clips = s._clips || [s];          // แถวนี้ยุบมาจากกี่คลิป (ใช้โชว์ชิป "N คลิป")
    return (
        <>
            <div className={'ag-add-row ag-saved-row' + (s.team_note ? ' has-note' : '')}>
                <div className="atr-name">
                    <span className="atr-num done">{n}</span>
                    <span className="ag-saved-name" title={s.account_name}>{s.account_name}</span>
                    {clips.length > 1 && <span className="ag-clip-chip" title={clips.map(c => c.clip_name || `คลิป ${c.clip_no}`).join(" · ")}>{clips.length} คลิป</span>}
                    <span className={`status ${st.cls} ag-saved-status`}>{st.label}</span>
                    {/* ปกติ Platform/Content Type ดูจากหัวกล่องอยู่แล้ว — โชว์ในแถวเฉพาะกล่องที่ยังไม่ระบุ */}
                    {showMeta && <span className="ag-saved-meta">{s.platform || '—'}</span>}
                </div>
                {/* LINK ACCOUNT ต่อจาก NAME (8 ธ.ค. 2026) — ตรงกับแถวกรอกรายชื่อ */}
                <span className="ag-saved-cell">{s.link_account ? <a href={s.link_account} target="_blank" rel="noreferrer"><Icon name="eye" size={14} /> ลิงก์</a> : '—'}</span>
                {/* Content Type กับ Style คนละเรื่องกัน แยกคอลัมน์ไม่ให้อ่านสับสน */}
                <span className="ag-saved-cell ag-ctype-cell">
                    {ctype
                        ? <span className="proc-ctype-chip">{ctype}</span>
                        : <span className="ctype-none">— ยังไม่ระบุ —</span>}
                    {/* ตะกร้ารายคน (ทีมตั้ง · 16 พ.ย. 2026) — ขึ้นเฉพาะคนที่ต่างจากหัวกล่อง */}
                    {cartOverride(s, group) !== null && <CartTag value={cartOverride(s, group)} agency own />}
                </span>
                <span className="ag-saved-cell ag-ctype-cell">
                    {splitCsv(fmt).length
                        ? splitCsv(fmt).map(x => <span className="proc-ctype-chip fmt" key={x}>{x}</span>)
                        : <span className="ctype-none">—</span>}
                </span>
                <span className="ag-saved-cell" title={s.tier || ""}>{s.tier || <span className="ctype-none">—</span>}</span>
                <span className="ag-saved-cell">{Number(s.followers) > 0 ? Number(s.followers).toLocaleString('en-US') : '—'}</span>
                <span className="ag-saved-cell"><ProductSummary value={s.product} max={2} /></span>
                {!agencyName && <span className="ag-saved-cell">{s.agency || '—'}</span>}
                {/* ไม่มีคอลัมน์ค่าตัว — ทีมกรอกที่หน้าแคมเปญ · เพิ่ม/ลดเซลล์ต้องแก้ grid-template ของ .ag-add-row ใน index.css ด้วย */}
                <div className="atr-action">
                    <button type="button" className="atr-edit" title="แก้ไขข้อมูล" onClick={() => onEdit(s)}><Icon name="edit" size={14} /></button>
                    <button type="button" className="atr-del" title="ลบรายชื่อนี้ออก" onClick={() => onDelete(s)}><Icon name="trash" size={14} /></button>
                </div>
            </div>
            {s.team_note && <div className="ag-team-note-banner">📝 <b>หมายเหตุจากทีม:</b> {s.team_note}</div>}
            {/* หมายเหตุของเอเจนซี่เอง — คนละช่องกับของทีม เขียนทับกันไม่ได้
                ใช้แจ้งเรทค่าตัวที่เสนอด้วย เพราะหน้านี้ไม่มีช่องค่าตัวแล้ว (ทีมกรอกค่าตัวจริงที่หน้าแคมเปญ) */}
            <div className="ag-note-row">
                <span className="ag-note-lbl">📝 หมายเหตุถึงทีม</span>
                <input className="ag-note-input" defaultValue={s.agency_note || ''}
                    placeholder="เช่น เรท ฿5,000/คลิป · คิวว่าง 20 ก.ย."
                    onBlur={e => { const v = e.target.value.trim(); if (v !== (s.agency_note || '')) onNote(s, v); }} />
            </div>
        </>
    );
}

function SubItem({ s, onEdit }) {
    const st = STATUS[s.status] || STATUS.submitted;
    return (
        <div className={'agency-item' + (s.team_note ? ' has-note' : '')}>
            <div style={{ minWidth: 0, flex: 1 }}>
                <div className="agency-item-name">
                    {s.account_name}
                    {s.link_account && <a href={s.link_account} target="_blank" rel="noreferrer" className="agency-item-link"><Icon name="eye" size={12} /> ลิงก์</a>}
                    {s.team_note && <span className="ag-note-flag" title={s.team_note}>📝 หมายเหตุ</span>}
                </div>
                <div className="agency-item-meta">
                    {s.platform && <span>{s.platform}</span>}
                    {s.tier && <span>· {s.tier}</span>}
                    {s.product && <span>· <ProductSummary value={s.product} /></span>}
                    {s.agency && <span>· {s.agency}</span>}
                </div>
                {s.team_note && <div className="ag-team-note-banner">📝 <b>หมายเหตุจากทีม:</b> {s.team_note}</div>}
            </div>
            <div className="agency-item-right">
                <span className={`status ${st.cls}`}>{st.label}</span>
                <button type="button" className="agency-item-edit" title="แก้ไขข้อมูล" onClick={() => onEdit(s)}><Icon name="edit" size={15} /></button>
            </div>
        </div>
    );
}
// กล่องกรอกรายชื่อของ 1 ช่อง = Platform + Content Type ที่ตายตัว
// กรอกในกล่องไหน = เป็นของช่องนั้น ไม่ต้องเลือก Platform / Content Type ทีละคน
// total = จำนวนคนทั้งหมดในช่องนี้ (ตอนกรองสินค้าอยู่ saved เหลือเฉพาะที่ตรง แต่ตัวเลขเทียบเป้าต้องนับทุกคน)
// matchesFilter = แถวใหม่ตรงตัวกรองสินค้าไหม · onClearFilter = ปุ่ม "ดูทุกสินค้า" ในข้อความที่บอกว่าซ่อนอยู่
function TypeBox({ token, group, platform, contentType, saved, total, quota, agencyName, startNo, onReload, onEdit, onDelete, onNote, matchesFilter, onClearFilter }) {
    const media = mediaFor(group, platform, contentType);
    const idBase = useId().replace(/:/g, '');   // id ของข้อความเตือนลิงก์ต่อแถว (aria-describedby)
    const tierOpts = tiersOf(group, platform, contentType);
    const prodOpts = productsFor(group, platform);
    const blank = () => ({ account_name: '', tier: tierOpts.length === 1 ? tierOpts[0] : '', followers: '', product: '', agency: '', link_account: '', saving: false });
    // เริ่มต้นไม่มีแถวกรอก — ต้องกด "เพิ่มรายชื่อ" ก่อนช่องกรอกถึงจะขึ้น
    // กันแถวเปล่าค้างอยู่ทุกกล่องจนดูเหมือนมีงานรอกรอกทั้งที่ยังไม่มีใครตั้งใจกรอก
    const [rows, setRows] = useState([]);
    const [err, setErr] = useState('');
    // ข้อความยืนยันบันทึก — ขึ้นเฉพาะตอนคนใหม่ไม่ตรงตัวกรองสินค้า (แถวจะไม่ขึ้นในรายการ) แล้วหายเองใน 6 วินาที
    const [savedNote, setSavedNote] = useState('');
    useEffect(() => {
        if (!savedNote) return undefined;
        const timer = setTimeout(() => setSavedNote(''), 6000);
        return () => clearTimeout(timer);
    }, [savedNote]);
    const upRow = (i, k, v) => setRows(rs => rs.map((x, idx) => idx === i ? { ...x, [k]: v } : x));
    // ใส่ลิงก์ช่อง → ชื่อ Account ขึ้นจากลิงก์ · ลิงก์ต้องเป็นของ Platform กล่องนี้ (18 พ.ย. 2026)
    // TikTok / Instagram / Lemon8: ชื่อมาจากลิงก์เท่านั้น ช่องชื่อล็อก + ลิงก์ต้องอ่าน @ชื่อ ได้ (8 ธ.ค. 2026 · แก้ชื่อทีหลังได้ที่ปุ่มแก้ไข)
    const lockName = nameFromLink(platform);
    const upLink = (i, v) => setRows(rs => rs.map((x, idx) => idx === i ? entryRowWithLink(x, platform, v) : x));
    const linkProblem = en => entryLinkProblem(platform, en.link_account);
    const addRow = () => setRows(rs => [...rs, blank()]);
    const removeRow = i => setRows(rs => rs.filter((_, idx) => idx !== i));
    // ช่องที่ยังไม่ได้กรอกในแถวนี้ — ใช้ทั้งปิดปุ่ม ✓ และบอกใน tooltip ว่าขาดอะไร
    // บังคับทุกช่องที่กล่องนี้เปิดให้กรอก รวม Product (ผู้ใช้สั่ง 6 ต.ค. 2026 · เดิมเว้น Product ไว้เติมทีหลัง)
    // เช็คเฉพาะช่องที่แสดงจริง — Tier ที่มีตัวเลือกเดียวถูกล็อกไว้แล้ว · Contact โผล่เฉพาะลิงก์ที่ยังไม่ผูกเอเจนซี่
    // · Product บังคับเมื่อกลุ่มมีสินค้าให้เลือก (ไม่มีตัวเลือก = กรอกไม่ได้ ห้ามล็อกปุ่มค้าง)
    const filled = v => String(v ?? '').trim() !== '';
    const missingOf = en => {
        const miss = [];
        // ชื่อมาจากลิงก์ = ไม่ต้องบอกขาดชื่อ (ช่องเตือนลิงก์ / "ขาด Link Account" บอกแทน)
        if (!lockName && !filled(en.account_name)) miss.push('ชื่อ Account');
        if (tierOpts.length > 1 && !filled(en.tier)) miss.push('Tier');
        if (!filled(en.followers)) miss.push('ยอดฟอล');
        if (prodOpts.length > 0 && !filled(en.product)) miss.push('Product');
        if (!agencyName && !filled(en.agency)) miss.push('Contact');
        if (!filled(en.link_account)) miss.push('Link Account');
        return miss;
    };

    async function saveRow(i) {
        const en = rows[i];
        const miss = missingOf(en);
        if (miss.length) { setErr('กรอกไม่ครบ ขาด: ' + miss.join(', ')); return; }
        const lp = linkProblem(en);
        if (lp) { setErr('Link Account: ' + lp); return; }
        const name = entryAccountName(platform, en);
        if (!name) { setErr('กรอกไม่ครบ ขาด: ชื่อ Account'); return; }
        const tier = tierOpts.length === 1 ? tierOpts[0] : en.tier;
        setErr(''); upRow(i, 'saving', true);
        try {
            await api(`/agency/${token}`, {
                method: 'POST',
                body: {
                    account_name: name, followers: Number(en.followers) || 0,
                    // Platform กับ Content Type มาจากกล่อง ไม่ได้ให้กรอก จะได้ไม่ใส่ผิดช่อง
                    platform, content_type: contentType || null, tier: tier || null,
                    // ไม่ส่งค่าตัว — แถวใหม่เป็น 0 ไว้ก่อน ทีมกรอกค่าตัวจริงที่หน้าแคมเปญ
                    product: en.product || null, agency: agencyName || en.agency || null,
                    link_account: normalizeAccountLink(en.link_account) || null, group_key: group.key
                }
            });
            // บันทึกแล้วเอาแถวออกเฉย ๆ ไม่เด้งแถวเปล่าใหม่ — ถ้าจะกรอกคนต่อไปให้กด "เพิ่มรายชื่อ" เอง
            setRows(rs => rs.filter((_, idx) => idx !== i));
            // คนใหม่ไม่ตรงตัวกรองสินค้าที่เลือกอยู่ = จะไม่ขึ้นในรายการ ต้องบอกว่าบันทึกแล้ว ไม่งั้นนึกว่าไม่ติดแล้วกรอกซ้ำ
            if (matchesFilter && !matchesFilter({ product: en.product || null })) {
                setSavedNote(`✓ บันทึก "${name}" แล้ว — ไม่ตรงสินค้าที่กรองอยู่ จึงไม่แสดงในรายการ`);
            }
            onReload();
        } catch (e) { setErr(e.message); upRow(i, 'saving', false); }
    }

    const hidden = total != null ? Math.max(0, total - saved.length) : 0;
    return (
        <div className="ag-typebox">
            <div className="ag-tb-head">
                <span className="adg-plat">📱 {platform}</span>
                {contentType
                    ? <span className="proc-ctype-chip">{contentType}</span>
                    : <span className="ctype-none">— ยังไม่ได้ตั้ง Content Type —</span>}
                {media.media_type && <span className="proc-ctype-chip media">{media.media_type}</span>}
                {splitCsv(media.content_format).map(x => <span className="proc-ctype-chip fmt" key={x}>{x}</span>)}
                {/* ติดตะกร้า (TikTok · 11 พ.ย. 2026) — บอกเอเจนซี่ว่าชุดนี้ KOL ต้องติดตะกร้าในคลิปหรือไม่ */}
                <CartTag value={cartFor(group, platform, contentType)} agency />
                <span className="ag-tb-count">{total != null ? total : saved.length}<span>/{quota || '—'}</span> คน</span>
            </div>
            {hidden > 0 && (
                <div className="ag-hidden-note">
                    ซ่อน {hidden} คนที่ไม่ตรงสินค้าที่กรองอยู่
                    {onClearFilter && <button type="button" onClick={onClearFilter}>ดูทุกสินค้า</button>}
                </div>
            )}
            {savedNote && <div className="agency-saved ag-tb-saved">{savedNote}</div>}
            {err && <div className="alert-error">{err}</div>}
            <div className="ag-add-scroll">
                <div className={'ag-add-grid' + (agencyName ? ' no-agency' : '')}>
                    <div className="ag-add-head"><span>NAME</span><span>LINK ACCOUNT</span><span>CONTENT TYPE</span><span>STYLE</span><span>TIER</span><span>FOLLOWER</span><span>PRODUCT</span>{!agencyName && <span>AGENCY</span>}<span /></div>
                    {saved.map((s, si) => <SavedGridRow key={s.id} s={s} n={startNo + si} group={group} agencyName={agencyName} boxType={contentType} onEdit={onEdit} onDelete={onDelete} onNote={onNote} />)}
                    {rows.map((en, i) => {
                        const miss = missingOf(en);
                        const lp = linkProblem(en);
                        return (
                        <div className={'ag-add-row' + (miss.length || lp ? ' incomplete' : '')} key={i}>
                            <div className="atr-name"><span className="atr-num">{startNo + saved.length + i}</span>
                                {lockName
                                    // ชื่อมาจากลิงก์ — ช่องล็อก (อ่านอย่างเดียว) · ยังไม่ใส่ลิงก์ = บอกให้ใส่ลิงก์
                                    ? <input value={entryAccountName(platform, en)} readOnly className="name-from-link" tabIndex={-1}
                                        placeholder="ใส่ลิงก์ → ชื่อขึ้นเอง" aria-label="ชื่อ Account (ขึ้นจาก Link Account)"
                                        title="ชื่อ Account ขึ้นจาก Link Account (แก้ชื่อทีหลังได้ที่ปุ่มแก้ไข)" />
                                    : <input value={en.account_name} onChange={e => upRow(i, 'account_name', e.target.value)} placeholder="ชื่อ Account" onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveRow(i); } }} />}
                            </div>
                            <div className="atr-link">
                                {/* ชื่อมาจากลิงก์ = Enter ที่ช่องลิงก์บันทึกแถว (แทนช่องชื่อที่ล็อกไว้) */}
                                <input type="url" value={en.link_account} onChange={e => upLink(i, e.target.value)}
                                    onKeyDown={lockName ? (e => { if (e.key === 'Enter') { e.preventDefault(); saveRow(i); } }) : undefined}
                                    placeholder={accountLinkPlaceholder(platform)} aria-label={'Link Account (' + platform + ')'}
                                    className={lp ? 'link-bad' : undefined} aria-invalid={lp ? true : undefined}
                                    aria-describedby={lp ? `tb-lw-${idBase}-${i}` : undefined}
                                    title={lp || (lockName ? 'ใส่ลิงก์หน้าโปรไฟล์ — ชื่อ Account ขึ้นจากลิงก์' : 'ใส่ลิงก์ช่องแล้วชื่อ Account ขึ้นให้เอง')} />
                                {/* ช่องแคบ: ข้อความสั้น · ข้อความเต็มอยู่ใน title และโปรแกรมอ่านจอ */}
                                {lp && <small className="atr-link-warn" id={`tb-lw-${idBase}-${i}`} role="alert" title={lp}>
                                    ⚠ {entryLinkShort(platform, en.link_account)}<span className="sr-only"> — {lp}</span>
                                </small>}
                            </div>
                            {/* Content Type กับ Style ล็อกตามกล่อง โชว์ไว้ให้เห็นว่ากรอกอยู่ช่องไหน */}
                            {contentType
                                ? <div className="ag-fixed-cell" title={contentType + ' (ล็อกตามกล่องนี้)'}>{contentType}</div>
                                : <div className="ag-fixed-cell muted">—</div>}
                            {media.content_format
                                ? <div className="ag-fixed-cell fmt" title={media.content_format + ' (ล็อกตามกล่องนี้)'}>{media.content_format}</div>
                                : <div className="ag-fixed-cell muted">—</div>}
                            {/* Tier มีอันเดียวก็ล็อกให้เลย หลายอันค่อยให้เลือก */}
                            {tierOpts.length === 1
                                ? <div className="ag-fixed-cell" title={tierOpts[0] + ' (ช่องนี้เปิดรับ Tier เดียว)'}>{tierOpts[0]}</div>
                                : (
                                    <select value={en.tier} disabled={tierOpts.length === 0}
                                        onChange={e => upRow(i, 'tier', e.target.value)}>
                                        <option value="">{tierOpts.length ? '— เลือก Tier —' : '— ไม่ได้ระบุ Tier —'}</option>
                                        {tierOpts.map(t => <option key={t} value={t}>{t}</option>)}
                                    </select>
                                )}
                            <input type="number" min="0" value={en.followers} onChange={e => upRow(i, 'followers', e.target.value)} placeholder="ยอดฟอล" />
                            <ProductMultiSelect value={en.product} options={prodOpts} onChange={v => upRow(i, 'product', v)} />
                            {/* ลิงก์นี้ผูกเอเจนซี่ไว้แล้ว ไม่ต้องมีช่องให้กรอกซ้ำทุกแถว */}
                            {!agencyName && <input value={en.agency} onChange={e => upRow(i, 'agency', e.target.value)} placeholder="Contact" />}
                            <div className="atr-action">
                                {/* กดบันทึกไม่ได้จนกว่าจะกรอกครบ + ลิงก์ตรง Platform — tooltip บอกว่าเหลือช่องไหน จะได้ไม่ต้องเดา */}
                                <button type="button" className="atr-ok"
                                    title={miss.length ? 'ยังกรอกไม่ครบ ขาด: ' + miss.join(', ') : lp ? 'Link Account: ' + lp : 'บันทึกรายชื่อนี้'}
                                    disabled={en.saving || miss.length > 0 || !!lp} onClick={() => saveRow(i)}>✓</button>
                                <button type="button" className="atr-x" title="ลบแถว" onClick={() => removeRow(i)}>×</button>
                            </div>
                        </div>
                        );
                    })}
                </div>
            </div>
            <button type="button" className="agency-add-row" onClick={addRow}><Icon name="plus" size={15} /> เพิ่มรายชื่อ</button>
        </div>
    );
}

// รายชื่อเก่าที่ยังจับเข้าช่องไหนไม่ได้ (บันทึกไว้ก่อนมี Content Type รายคน) — ดูอย่างเดียว
// hidden = จำนวนที่ถูกซ่อนเพราะตัวกรองสินค้า
function LeftoverBox({ rows, group, agencyName, onEdit, onDelete, onNote, hidden = 0, onClearFilter }) {
    return (
        <div className="ag-typebox ag-typebox-left">
            <div className="ag-tb-head">
                <span className="ctype-none">— ยังไม่ระบุ Content Type ({rows.length + hidden} คน) —</span>
                <span className="ag-tb-note">บันทึกไว้ก่อนมีการแยกช่อง · กดแก้ไขเพื่อระบุได้</span>
            </div>
            {hidden > 0 && (
                <div className="ag-hidden-note">
                    ซ่อน {hidden} คนที่ไม่ตรงสินค้าที่กรองอยู่
                    {onClearFilter && <button type="button" onClick={onClearFilter}>ดูทุกสินค้า</button>}
                </div>
            )}
            <div className="ag-add-scroll">
                <div className={'ag-add-grid' + (agencyName ? ' no-agency' : '')}>
                    <div className="ag-add-head"><span>NAME</span><span>LINK ACCOUNT</span><span>CONTENT TYPE</span><span>STYLE</span><span>TIER</span><span>FOLLOWER</span><span>PRODUCT</span>{!agencyName && <span>AGENCY</span>}<span /></div>
                    {rows.map((s, si) => <SavedGridRow key={s.id} s={s} n={si + 1} group={group} agencyName={agencyName} showMeta onEdit={onEdit} onDelete={onDelete} onNote={onNote} />)}
                </div>
            </div>
        </div>
    );
}

// ขอบเขตที่ลิงก์นี้เห็นในกลุ่มหนึ่ง: Platform ที่รับผิดชอบ (หรือที่กำลังกรอง) + สินค้าของ Platform เหล่านั้น
// ใช้ทั้งแท็บรายชื่อ (GroupSection) และหัวกลุ่มในแท็บ On Process ให้เห็นตรงกัน
// scope = agency_scope จาก server · Platform คิดทีละกลุ่ม (30 พ.ย. 2026 — กลุ่ม 2 ทำ Facebook ด้วยได้ โดยกลุ่มอื่นไม่เห็น Facebook)
// กรอง Platform ที่กลุ่มนี้ไม่ได้รับผิดชอบ = ว่าง (ผู้เรียกซ่อนกลุ่ม) — เดิมคืน [ตัวที่กรอง] แม้กลุ่มไม่มี
function agencyScopeOf(group, scope = {}, platFilter = 'all') {
    const mine = agencyGroupPlatforms(scope, group);
    const platforms = platFilter !== 'all' ? mine.filter(p => p === platFilter) : mine;
    const products = platforms.length
        ? [...new Set(platforms.flatMap(p => productsFor(group, p)))]
        : [];
    return { platforms, products };
}

// section 1 กลุ่มสินค้า — โชว์ความต้องการ (Platform/Tier/จำนวน) + กล่องกรอกแยกตาม Content Type
// productFilter / knownCodes = ตัวกรองสินค้าของแท็บรายชื่อ — ซ่อนเฉพาะแถวที่ไม่ตรง ตัวเลขเทียบเป้ายังนับทุกคน
// hidden = ตัวกรองกลุ่มไม่ได้เลือกกลุ่มนี้ — ซ่อนเฉย ๆ ไม่ถอดออก แถวที่พิมพ์ค้างไว้ (ยังไม่กด ✓) ใน TypeBox จะได้ไม่หายตอนสลับกลุ่ม
// onPickProduct(code, add) = กดรหัสสินค้าที่หัวกลุ่มเพื่อกรอง (ตัวกรองสินค้าของแท็บรายชื่อ · 21 ต.ค. 2026)
function GroupSection({ token, group, gi, subs, onReload, onEdit, onDelete, onNote, agencyName, scope = {}, platFilter = 'all', productFilter = [], knownCodes = [], onClearProductFilter, onPickProduct, hidden = false }) {
    // Platform ที่กำลังดูอยู่ — งบ / จำนวนคน / Content ต่อคน ต้องคิดเฉพาะขอบเขตนี้ (ของกลุ่มนี้กลุ่มเดียว)
    const { platforms: scopePlats, products: groupProducts } = agencyScopeOf(group, scope, platFilter);
    // เห็นแค่แถวของ Platform ที่เจ้านี้รับผิดชอบในกลุ่มนี้ ไม่ใช่ทั้งกลุ่ม · ขอบเขตว่าง (กรอง Platform ที่กลุ่มนี้ไม่มี) = ไม่มีแถว
    const myAllocs = scopePlats.length ? allocsInScope(group, scopePlats) : [];
    const myKol = myAllocs.reduce((s, a) => s + (Number(a.kols) || 0), 0);
    // API ส่งมาแบบใหม่สุดขึ้นก่อน — กลับด้านให้คนที่บันทึกทีหลังต่อท้ายลงมาเรื่อย ๆ
    const groupRows = subs.filter(s => s.group_key === group.key && (platFilter === 'all' || s.platform === platFilter))
        .slice().sort((a, b) => (a.submitted_at || '').localeCompare(b.submitted_at || '') || (a.id - b.id));
    // หน้านี้ = หน้าคัดเลือก "คน" จึงยุบแถวพี่น้อง (คนเดียวกันหลายคลิป) ให้เหลือคนละ 1 แถว
    const groupSubs = collapseByPerson(groupRows);
    // 1 คนทำกี่ Content ขึ้นกับ Platform — ต่าง Platform ตั้งไม่เท่ากันได้ (0 = ไม่เท่ากัน)
    // คิดด้วยตัวช่วยเดียวกับแท็บรายชื่อฝั่งทีม (GroupNeedHead) ตัวเลขสองฝั่งจะได้ตรงกัน
    const { perClip, clips: scopeClips } = groupClipNeed(group, scopePlats);
    const total = myKol || group.kol_count || 0;
    // ทีมแยกจำนวน KOL ต่อสินค้า — ต้องการกี่คน / ลิงก์นี้ส่งแล้วกี่คน ของแต่ละสินค้า (Platform ในขอบเขตที่ดูอยู่ · ไม่นับคนที่ไม่ถูกเลือก)
    const productNeeds = productKolProgress(group, subs, scopePlats);

    // ช่องกรอก 1 ช่อง = Platform + Content Type — กรอกในช่องไหนก็เป็นของช่องนั้น ไม่ต้องติ๊กเอง
    const cells = scopePlats.length ? contentCells(group, scopePlats) : [];   // [] ของ contentCells = ทุก Platform — ห้ามส่งตอนขอบเขตว่าง
    const known = new Set(cells.map(cellKey));
    // คนที่มีคลิปของสินค้าที่เลือก (คนละหลายคลิป = เช็คทุกคลิป)
    const showPerson = s => (s._clips || [s]).some(c => matchProducts(c, productFilter, knownCodes));
    const leftoverAll = groupSubs.filter(s => !known.has(cellKeyOf(group, s)));
    const leftover = leftoverAll.filter(showPerson);
    const filtering = productFilter.length > 0;
    const matchesFilter = filtering ? s => matchProducts(s, productFilter, knownCodes) : null;

    // เป้าจำนวน Content = ผลรวมของ (คนที่ต้องการ × Content ต่อคน) ของแต่ละ Platform ในขอบเขต
    const totalClips = scopeClips || total;
    // แถบงบกลุ่ม + ปุ่มหารเฉลี่ย/ล้างงบ ย้ายไปอยู่หน้าแคมเปญฝั่งทีมแล้ว (ProjectDetail → DivideFeesModal)
    // ที่นั่นมีตัวอย่างก่อนบันทึก กันคนแก้ทับกัน และบันทึกประวัติ — หน้านี้จึงไม่มีปุ่มที่เขียนค่าตัวทั้งกลุ่มอีก
    // รอบ 2: ค่าตัวรายคนก็ย้ายไปด้วย หน้านี้ไม่มีช่องกรอก/ไม่แสดงค่าตัวเลย (บัญชีเอเจนซี่ได้ budget เป็น null อยู่แล้ว)
    // เอเจนซี่แจ้งเรทที่เสนอผ่านแชท หรือช่อง "หมายเหตุถึงทีม" ใต้แต่ละแถว

    let runningNo = 1;
    return (
        <div className="agency-card ag-group" style={hidden ? { display: 'none' } : undefined}>
            {/* หัวกลุ่ม (ต้องการกี่คน · Concept · สินค้า · ส่งแล้ว/ต้องการ · บรีฟ · ชื่อคลิป) ใช้ตัวเดียวกับแท็บรายชื่อฝั่งทีม
                แก้หน้าตาที่ GroupNeedHead ที่เดียว — Concept / สินค้า จำกัดเฉพาะที่ลิงก์นี้เห็น */}
            <GroupNeedHead group={group} gi={gi} products={groupProducts} platforms={scopePlats}
                need={total} perClip={perClip} needClips={totalClips}
                sent={groupSubs.length} sentClips={groupRows.length} productNeeds={productNeeds}
                pickedProducts={productFilter} onPickProduct={onPickProduct} />

            {cells.map(c => {
                const key = cellKey(c);
                const mineAll = groupSubs.filter(s => cellKeyOf(group, s) === key);
                const mine = mineAll.filter(showPerson);
                const startNo = runningNo;
                runningNo += mine.length;
                return (
                    <TypeBox key={key} token={token} group={group}
                        platform={c.platform} contentType={c.contentType}
                        saved={mine} total={mineAll.length} quota={quotaOf(group, c.platform, c.contentType || null)}
                        matchesFilter={matchesFilter} onClearFilter={filtering ? onClearProductFilter : null}
                        agencyName={agencyName} startNo={startNo}
                        onReload={onReload} onEdit={onEdit} onDelete={onDelete} onNote={onNote} />
                );
            })}
            {leftoverAll.length > 0 && (
                <LeftoverBox rows={leftover} group={group} agencyName={agencyName}
                    hidden={leftoverAll.length - leftover.length} onClearFilter={filtering ? onClearProductFilter : null}
                    onEdit={onEdit} onDelete={onDelete} onNote={onNote} />
            )}
        </div>
    );
}

export default function AgencyPortal() {
    const { token } = useParams();
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const [showPw, setShowPw] = useState(false);   // โมดัลเปลี่ยนรหัสผ่านของตัวเอง
    const [info, setInfo] = useState(null);
    const [error, setError] = useState('');
    // เริ่มต้นไม่มีแถวกรอก — ต้องกด "เพิ่มรายชื่อ" ก่อนช่องกรอกถึงจะขึ้น (เหมือนฟอร์มแบบกล่อง)
    const [entries, setEntries] = useState([]);
    const [savedMsg, setSavedMsg] = useState('');
    const [tab, setTab] = useState('list'); // list | process
    const [editSub, setEditSub] = useState(null); // KOL ที่กำลังแก้ไข
    const [stage, setStage] = useState('all');    // ตัวกรองขั้นงานจากการ์ดสรุป
    const [platFilter, setPlatFilter] = useState('all');   // ดูทีละ Platform เมื่อเจ้านี้รับหลาย Platform
    const [prodFilter, setProdFilter] = useState([]);      // ตัวกรองสินค้าในแท็บรายชื่อ — เลือกได้หลายตัว ([] = ทุกสินค้า)
    const [listGroup, setListGroup] = useState('all');     // ตัวกรองกลุ่มในแท็บรายชื่อ ('__none' = คนที่ไม่อยู่กลุ่มไหน) — แท็บ On Process มีของตัวเองในตาราง
    const [badges, setBadges] = useState({ listNew: false, processNew: false });
    const [toasts, setToasts] = useState([]);       // แจ้งเตือนเด้งอัตโนมัติ (Feedback/สถานะดราฟจากทีม)
    const toastId = useRef(0);
    const prevSnap = useRef(null);                   // สถานะ Feedback/ดราฟรอบก่อน (ไว้เทียบหาของใหม่)
    const pushToast = (text, kind = 'info') => {
        const id = ++toastId.current;
        setToasts(ts => [...ts, { id, text, kind }]);
        setTimeout(() => setToasts(ts => ts.filter(t => t.id !== id)), 9000);
    };

    function load() {
        api(`/agency/${token}`).then(res => setInfo(res.data)).catch(err => setError(err.message));
    }
    useEffect(() => { load(); }, [token]);
    // ชิปกลุ่มที่เลือกไว้หายไป (กลุ่มถูกเอาออกจากลิงก์ / คนตกกลุ่มคนสุดท้ายหาย) — หน้าถอยเป็น "ทั้งหมด" อยู่แล้ว
    // ล้างค่าที่จำไว้ด้วย ไม่งั้นพอชิปนั้นกลับมาในรอบโหลดซ้ำ หน้าจะกระโดดไปกรองกลุ่มเก่าเองโดยไม่มีใครกด
    useEffect(() => {
        if (!info || listGroup === 'all') return;
        const opts = groupFilterOptions(info.ad_groups || [], info.submissions || [], countPeople);
        if (normalizeGroupSel(listGroup, opts) === 'all') setListGroup('all');
    }, [info, listGroup]);
    // บันทึกหมายเหตุของเอเจนซี่ (ไม่ต้อง reload ทั้งหน้า — ค่าอยู่ในช่องอยู่แล้ว)
    async function saveNote(sub, text) {
        try { await api(`/agency/${token}/submissions/${sub.id}`, { method: 'PUT', body: { agency_note: text || null } }); }
        catch (err) { alert(err.message); }
    }

    // ลบรายชื่อของตัวเองออก — ถ้าทีมคัดเลือกไปแล้วต้องเตือนให้หนักกว่าเดิม
    async function deleteSub(sub) {
        const picked = sub.status === 'confirmed';
        const warn = picked
            ? `\n⚠️ ทีมคัดเลือก "${sub.account_name}" ไปแล้ว ลบแล้วงานที่บันทึกไว้จะหายไปด้วย`
            : '';
        if (!window.confirm(`ลบ "${sub.account_name}" ออกจากรายชื่อ?${warn}\nลบแล้วกู้คืนไม่ได้`)) return;
        try {
            await api(`/agency/${token}/submissions/${sub.id}`, { method: 'DELETE' });
            load();
        } catch (err) { alert(err.message); }
    }


    // แจ้งเตือนแท็บ: เปิดแท็บไหนอยู่ = เห็นแล้ว, แท็บอื่นเด้ง badge ถ้าทีมมีอัปเดตใหม่ (รอโหลดข้อมูลก่อนค่อย seed)
    useEffect(() => {
        if (!info) return;
        const subs = info.submissions || [];
        seedDraftsSeen(token, subs);
        markSeen(token, tab, subs);
        setBadges(tabBadges(token, subs));
    }, [info, tab, token]);

    // ตรวจจับ Feedback / สถานะดราฟใหม่จากทีม แล้วเด้งแจ้งเตือนอัตโนมัติ (ไม่ต้องรีเฟรช)
    useEffect(() => {
        if (!info) return;
        const subs = info.submissions || [];
        const snap = {};
        subs.forEach(s => {
            snap[s.id] = {
                fb: [s.feedback, s.feedback2, s.feedback3, s.feedback4, s.feedback5].map(x => x || '').join('¦'),
                st: s.draft_status || '',
                pc: s.post_check || '',
                pcNote: s.post_check_note || '',
                name: s.account_name
            };
        });
        const prev = prevSnap.current;
        if (prev) {   // ข้ามรอบแรก (กันเด้งย้อนหลัง) — เด้งเฉพาะที่เปลี่ยนจริงระหว่าง poll
            subs.forEach(s => {
                const p = prev[s.id]; const c = snap[s.id];
                if (!p) return;
                // ทีมส่งข้อมูลโพสต์กลับให้แก้ — เด้งเสมอ (อยู่แท็บไหนก็เห็น)
                if (c.pc === 'returned' && p.pc !== 'returned') {
                    pushToast(`↩ ทีมให้แก้ข้อมูลโพสต์: ${c.name}${c.pcNote ? ' — ' + c.pcNote : ''} (ดูที่แท็บ On Process)`, 'warn');
                }
                if (c.fb !== p.fb && c.fb.replace(/¦/g, '').trim()) {
                    pushToast(`💬 มี Feedback ใหม่จากทีม: ${c.name} — เปิด View Draft เพื่อดู`, 'fb');
                } else if (c.st !== p.st && c.st) {
                    const label = c.st === 'approve' ? 'อนุมัติดราฟแล้ว ✓' : c.st === 'revise' ? 'ขอให้แก้ไขดราฟ ↻' : c.st;
                    pushToast(`🔔 ทีมอัปเดตสถานะดราฟ: ${c.name} — ${label}`, c.st === 'approve' ? 'ok' : 'warn');
                }
            });
        }
        prevSnap.current = snap;
    }, [info]);

    // โหลดซ้ำเป็นระยะ เพื่อเห็นอัปเดตจากฝั่งทีมแบบไม่ต้องรีเฟรช
    useEffect(() => {
        const t = setInterval(load, 20000);
        return () => clearInterval(t);
    }, [token]);

    function updateEntry(i, k, v) { setEntries(es => es.map((e, idx) => idx === i ? { ...e, [k]: v } : e)); }
    // ใส่ลิงก์ช่อง → ยังไม่เลือก Platform = ตั้งตามลิงก์ · เติมชื่อ Account ให้เอง (ไม่ทับชื่อที่พิมพ์เอง · 18 พ.ย. 2026)
    // autoPlatform = Platform ที่ระบบตั้งจากลิงก์ (ไม่ส่ง server) — ลิงก์เปลี่ยน = Platform เปลี่ยนตาม จนกว่าคนจะเลือกเอง (ผลรีวิว 18 พ.ย.)
    function updateEntryLink(i, v) {
        setEntries(es => es.map((e, idx) => {
            if (idx !== i) return e;
            const auto = !e.platform || e.platform === e.autoPlatform;
            let plat = e.platform, autoPlatform = e.autoPlatform || '';
            if (auto) {
                const fromLink = platformOfUrl(normalizeAccountLink(v));
                plat = PLATFORMS.includes(fromLink) ? fromLink : '';
                autoPlatform = plat;
            }
            // TikTok / Instagram / Lemon8 = ชื่อมาจากลิงก์เท่านั้น (8 ธ.ค. 2026 · entryRowWithLink) · Platform อื่นกติกาเดิม
            return entryRowWithLink({ ...e, platform: plat, autoPlatform }, plat, v);
        }));
    }
    // เลือก Platform เอง → เลิกตามลิงก์ · ชื่อตามลิงก์ที่ใส่ไว้ของ Platform ใหม่ (Facebook: เติมเฉพาะช่องชื่อว่าง / ชื่อที่ระบบเติม)
    function updateEntryPlatform(i, p) {
        setEntries(es => es.map((e, idx) => (idx !== i ? e : entryRowWithLink({ ...e, platform: p, autoPlatform: '' }, p, e.link_account))));
    }
    function addEntry() { setEntries(es => [...es, emptyEntry()]); }
    function removeEntry(i) { setEntries(es => es.filter((_, idx) => idx !== i)); }
    // ช่องที่ยังไม่ได้กรอก — ใช้ทั้งปิดปุ่ม ✓ และบอกใน tooltip ว่าขาดอะไร
    // บังคับทุกช่อง รวม Product (ผู้ใช้สั่ง 6 ต.ค. 2026 · กติกาเดียวกับฟอร์มแบบกล่อง)
    // Agency ข้ามเมื่อลิงก์ผูกชื่อเอเจนซี่ไว้แล้ว เพราะช่องนั้นล็อกเป็นอ่านอย่างเดียว
    const entryFilled = v => String(v ?? '').trim() !== '';
    function missingEntry(en) {
        const miss = [];
        // ชื่อมาจากลิงก์ (TikTok / Instagram / Lemon8) = ไม่ต้องบอกขาดชื่อ (ช่องเตือนลิงก์ / "ขาด Link Account" บอกแทน)
        if (!nameFromLink(en.platform) && !entryFilled(en.account_name)) miss.push('ชื่อ Account');
        if (!entryFilled(en.platform)) miss.push('Platform');
        if (!entryFilled(en.tier)) miss.push('Tier');
        // ไม่มีคลังสินค้าก็ยังมีช่องพิมพ์เอง — บังคับได้เสมอ
        if (!entryFilled(en.product)) miss.push('Product');
        if (!info.agency_name && !entryFilled(en.agency)) miss.push('Agency');
        if (!entryFilled(en.link_account)) miss.push('Link Account');
        return miss;
    }

    async function saveRow(i) {
        const en = entries[i];
        const miss = missingEntry(en);
        if (miss.length) { setError('กรอกไม่ครบ ขาด: ' + miss.join(', ')); return; }
        const lp = entryLinkProblem(en.platform, en.link_account);
        if (lp) { setError('Link Account: ' + lp); return; }
        const name = entryAccountName(en.platform, en);
        if (!name) { setError('กรอกไม่ครบ ขาด: ชื่อ Account'); return; }
        setError('');
        updateEntry(i, 'saving', true);
        try {
            await api(`/agency/${token}`, {
                method: 'POST',
                body: {
                    account_name: name,
                    platform: en.platform,
                    tier: en.tier || null,
                    product: en.product || null,
                    agency: info.agency_name || en.agency || null,
                    // ไม่ส่งค่าตัว — ทีมกรอกที่หน้าแคมเปญ
                    link_account: normalizeAccountLink(en.link_account) || null
                }
            });
            // บันทึกแล้วเอาแถวออกเฉย ๆ ไม่สร้างแถวว่างใหม่ — จะกรอกคนต่อไปให้กด "เพิ่มรายชื่อ" เอง
            setEntries(es => es.filter((_, idx) => idx !== i));
            setSavedMsg(`✓ บันทึก "${name}" แล้ว`);
            load();
            setTimeout(() => setSavedMsg(''), 3000);
        } catch (err) {
            setError(err.message);
            updateEntry(i, 'saving', false);
        }
    }

    if (error && !info) return <div className="agency-page"><div className="agency-card"><div className="alert-error">{error}</div></div></div>;
    if (!info) return <div className="agency-page"><div className="empty" style={{ padding: 60 }}>กำลังโหลด...</div></div>;

    const subs = info.submissions || [];
    // products อาจเป็น string (ข้อมูลเดิม) หรือ { name, target } → ใช้เฉพาะชื่อในหน้า Agency
    const products = (info.products || []).map(p => (typeof p === 'string' ? p : p.name));
    // ขอบเขตงานที่เอเจนซี่เจ้านี้รับผิดชอบ (ถ้าทีมกำหนดไว้)
    const scope = info.agency_scope || {};
    const scopeProducts = scope.products || [];
    const scopePlatforms = scope.platforms || [];
    // Platform ที่เจ้านี้รับผิดชอบจริง = รวมของทุกกลุ่มที่เห็น (คิดทีละกลุ่ม · 30 พ.ย. 2026) — ไม่มีกลุ่ม = ตามลิงก์
    const groupPlatsOf = g => agencyGroupPlatforms(scope, g);
    const myPlatforms = (info.ad_groups || []).length
        ? [...new Set((info.ad_groups || []).flatMap(groupPlatsOf))]
        : scopePlatforms;
    // ป้าย Platform ที่รับผิดชอบ: กลุ่มทำไม่เท่ากัน (กลุ่ม 2 ทำ Facebook ด้วย) = บอกเลขกลุ่มต่อท้าย Platform ที่ไม่ได้ทำทุกกลุ่ม
    const platGroupsNote = p => {
        const gs = info.ad_groups || [];
        const has = gs.map((g, gi) => (groupPlatsOf(g).includes(p) ? gi + 1 : 0)).filter(Boolean);
        return has.length && has.length < gs.length ? ` (กลุ่มที่ ${has.join(', ')})` : '';
    };
    const scopeKol = scope.kol_count || 0;
    const formProducts = scopeProducts.length ? scopeProducts : products;   // จำกัดสินค้าในฟอร์มตามที่รับผิดชอบ
    // บรีฟต่อสินค้า เฉพาะของเจ้านี้
    const briefEntries = Object.entries(info.product_briefs || {}).filter(([, b]) => b && (b.link || b.file));
    const openBriefFile = code => window.open(`/api/agency/${token}/product-brief/${encodeURIComponent(code)}/file`, '_blank');
    // บรีฟตาม Platform เลิกใช้แล้ว (ซ้ำกับบรีฟหลักของแคมเปญ) เหลือบรีฟหลัก + บรีฟต่อสินค้า
    const mainBrief = info.brief_link || null;   // บรีฟหลักของแคมเปญ (ทั้งแคมเปญ ไม่แยก Platform/สินค้า)
    const isAgencyLink = !!info.agency_name;                 // ลิงก์แยกต่อเจ้า (ไม่ใช่ลิงก์รวมเดิม)
    // การ์ดงบต่อ Platform เอาออกจากหน้านี้แล้วสำหรับทุกบัญชี — ทีมดูงบได้ที่หน้าแคมเปญ (ProjectDetail)
    const displayTarget = scopeKol > 0 ? scopeKol : (info.kol_target || 0); // เป้าหมาย KOL ที่เจ้านี้รับผิดชอบ
    const adGroups = info.ad_groups || [];
    const groupKeys = new Set(adGroups.map(g => g.key));
    const knownCodes = knownProductCodes(adGroups, subs);
    const platSubs = subs.filter(s => platFilter === 'all' || s.platform === platFilter);
    const ungrouped = subs.filter(s => (!s.group_key || !groupKeys.has(s.group_key)) && matchProducts(s, prodFilter, knownCodes));
    // แคมเปญที่ไม่มีกลุ่มสินค้า (ฟอร์มเดี่ยวแบบเดิม) ก็ต้องกรองตามสินค้าที่เลือก
    const noGroupShown = subs.filter(s => matchProducts(s, prodFilter, knownCodes));
    // ตัวกรองกลุ่มของแท็บรายชื่อ (ผู้ใช้ขอ 19 ต.ค. 2026 · แบบเดียวกับแท็บรายชื่อฝั่งทีม) — นับเป็นคน · ทุกกลุ่มที่ลิงก์นี้เห็น รวมกลุ่มที่ยังไม่มีคน
    // คุมแค่ว่าการ์ดกลุ่มไหนขึ้น ไม่แตะตัวเลขบนชิปแพลตฟอร์ม/สินค้า · ชิปที่เลือกไว้หายไป (เช่นคนตกกลุ่มคนสุดท้ายถูกลบ) = ถอยเป็น "ทั้งหมด" เอง
    const groupOpts = groupFilterOptions(adGroups, subs, countPeople);
    const curGroup = normalizeGroupSel(listGroup, groupOpts);

    return (
        <div className="agency-page">
            {/* แจ้งเตือนเด้งอัตโนมัติ (มุมขวาบน) */}
            {toasts.length > 0 && (
                <div className="ag-toasts">
                    {toasts.map(t => (
                        <div className={'ag-toast ' + (t.kind || 'info')} key={t.id}>
                            <span>{t.text}</span>
                            <button type="button" onClick={() => setToasts(ts => ts.filter(x => x.id !== t.id))} title="ปิด">×</button>
                        </div>
                    ))}
                </div>
            )}
            <div className="agency-wrap wide">
                {/* แถบบัญชีที่ล็อกอินอยู่ — หน้านี้ไม่มีเมนูด้านข้าง ปุ่มพวกนี้เลยต้องอยู่ตรงนี้ */}
                {user && (
                    <div className="ag-account">
                        <div className="ag-account-who">
                            <Icon name="users" size={15} />
                            <span className="ag-account-name">{user.username}</span>
                            <span className="ag-account-role">{ROLE_LABEL[user.role] || user.role}</span>
                        </div>
                        <div className="ag-account-btns">
                            <button type="button" className="btn-changepw" onClick={() => setShowPw(true)}>
                                <Icon name="edit" size={14} /> เปลี่ยนรหัสผ่าน
                            </button>
                            <button type="button" className="btn-logout" onClick={() => { logout(); navigate("/login"); }}>
                                <Icon name="logout" size={15} /> ออกจากระบบ
                            </button>
                        </div>
                    </div>
                )}
                {showPw && <ChangePasswordModal onClose={() => setShowPw(false)} />}
                {/* หัวเรื่อง */}
                <div className="agency-hero">
                    <div className="agency-hero-badge"><Icon name="star" size={22} /></div>
                    <div>
                        <div className="agency-hero-sub">แบบฟอร์มส่งรายชื่อ Influencer{info.agency_name ? ` · สำหรับ ${info.agency_name}` : ''}</div>
                        <h1 className="agency-hero-title">{info.project_name}</h1>
                        <div className="agency-hero-meta">
                            {info.brand && <span className="pd-chip"><Icon name="tag" size={12} /> {info.brand}</span>}
                            {info.agency_name && <span className="pd-chip"><Icon name="users" size={12} /> {info.agency_name}</span>}
                        </div>
                    </div>
                </div>

                {/* ข้อมูลแคมเปญ */}
                <div className="agency-card agency-info">
                    <h3>ข้อมูลแคมเปญ</h3>
                    <div className="agency-info-grid">
                        <div className="agency-info-item span2">
                            <div className="agency-info-k">รายละเอียดแคมเปญ</div>
                            <div className="agency-info-v">{info.objective || '—'}</div>
                        </div>
                        <div className="agency-info-item">
                            <div className="agency-info-k">จำนวน KOL ที่คัดเลือกแล้ว</div>
                            <div className="agency-info-v big">{countPeople(subs.filter(s => s.status === 'confirmed'))} <span className="agency-info-unit">{displayTarget ? `/ เป้าหมาย ${displayTarget} คน` : `/ ส่งมา ${countPeople(subs)} คน`}</span></div>
                        </div>
                        <div className="agency-info-item">
                            <div className="agency-info-k">สินค้าที่คุณรับผิดชอบ {formProducts.length > 0 && <span className="adg-count">({formProducts.length})</span>}</div>
                            <div style={{ marginTop: 4 }}><ProductChips products={formProducts} /></div>
                        </div>
                        <div className="agency-info-item">
                            <div className="agency-info-k">Platform ที่รับผิดชอบ</div>
                            <div>{(adGroups.length ? myPlatforms.length : scopePlatforms.length) ? <div className="chip-list" style={{ marginTop: 4 }}>{(adGroups.length ? myPlatforms : scopePlatforms).map(p => <span className="chip-item" key={p} style={{ padding: '4px 11px' }}>{p}{adGroups.length ? platGroupsNote(p) : ''}</span>)}</div> : <span className="muted">ทุก Platform</span>}</div>
                        </div>
                    </div>
                </div>

                {/* บรีฟของเจ้านี้ — บรีฟหลักของแคมเปญ + บรีฟต่อสินค้า */}
                {(mainBrief || briefEntries.length > 0) && (
                    <div className="agency-card">
                        <h3>📄 บรีฟงานของคุณ <span className="dash-section-sub">บรีฟหลักของแคมเปญ และบรีฟของสินค้าที่คุณรับผิดชอบ</span></h3>
                        {mainBrief && (
                            <>
                                <div className="pbrief-group-lbl">บรีฟหลักของแคมเปญ</div>
                                <div className="pbrief-view-list" style={{ marginBottom: briefEntries.length ? 16 : 0 }}>
                                    <div className="pbrief-view">
                                        <span className="pbrief-view-name">📋 ทั้งแคมเปญ</span>
                                        <a className="brief-link" href={mainBrief} target="_blank" rel="noreferrer"><Icon name="eye" size={14} /> เปิดลิงก์บรีฟ</a>
                                    </div>
                                </div>
                            </>
                        )}
                        {briefEntries.length > 0 && (
                            <>
                                <div className="pbrief-group-lbl">บรีฟต่อสินค้า</div>
                                <div className="pbrief-view-list">
                                    {briefEntries.map(([code, b]) => (
                                        <div className="pbrief-view" key={code}>
                                            <span className="pbrief-view-name">{productLabel(code)}</span>
                                            {b.link && <a className="brief-link" href={b.link} target="_blank" rel="noreferrer"><Icon name="eye" size={14} /> เปิดลิงก์บรีฟ</a>}
                                            {b.file && <button type="button" className="brief-link pbrief-file-open" onClick={() => openBriefFile(code)}><Icon name="file" size={14} /> {b.file.original}</button>}
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                )}

                {/* แท็บ — แบบกล่องเหมือนหน้าแคมเปญฝั่งทีม (8 ต.ค. 2026 เส้นใต้เดิมจมไปกับพื้นหลัง มองไม่ค่อยเห็น) */}
                <div className="agency-tabs hub-tabs proj-type-tabs ag-tabs" role="tablist" aria-label="Influencers List / On Process">
                    <button type="button" role="tab" aria-selected={tab === 'list'} className={tab === 'list' ? 'active' : ''} onClick={() => setTab('list')}>
                        Influencers List
                        {badges.listNew && <span className="tab-new-dot" title="มีอัปเดตใหม่" />}
                    </button>
                    <button type="button" role="tab" aria-selected={tab === 'process'} className={tab === 'process' ? 'active' : ''} onClick={() => setTab('process')}>
                        On Process {subs.filter(s => s.status === 'confirmed').length > 0 && <span className="agency-tab-count">{subs.filter(s => s.status === 'confirmed').length}</span>}
                        {/* ทีมส่งข้อมูลโพสต์กลับให้แก้ — ป้ายค้างจนกว่าจะแก้ (เปิดหน้าใหม่ก็ยังเห็น) */}
                        {subs.some(s => s.status === 'confirmed' && s.post_check === 'returned') && (
                            <span className="tab-check-count returned" title="ทีมส่งข้อมูลโพสต์กลับให้แก้">
                                ให้แก้ {subs.filter(s => s.status === 'confirmed' && s.post_check === 'returned').length}
                            </span>
                        )}
                        {badges.processNew && <span className="tab-new-dot" title="มีอัปเดตใหม่" />}
                    </button>
                </div>

                {/* แถบปุ่มกรองกลุ่ม (แท็บรายชื่อ) — โชว์เมื่อลิงก์นี้เห็นเกิน 1 กลุ่ม (นับ "ไม่ระบุกลุ่ม" ด้วย)
                    วางบนสุดเหมือนฝั่งทีม เพราะกลุ่มเป็นการแบ่งระดับใหญ่กว่าแพลตฟอร์ม · ยังไม่มีรายชื่อก็โชว์ จะได้เลือกดู/กรอกทีละกลุ่ม */}
                {tab === 'list' && groupOpts.length > 1 && (
                    <div className="proc-platfilter ag-groupfilter">
                        <span className="proc-platfilter-lbl">กลุ่ม:</span>
                        <button type="button" className={'proc-plat-chip' + (curGroup === 'all' ? ' on' : '')}
                            onClick={() => setListGroup('all')}>ทั้งหมด ({countPeople(subs)})</button>
                        {groupOpts.map(o => (
                            <button type="button" key={o.key}
                                className={'proc-plat-chip' + (curGroup === o.key ? ' on' : '')}
                                title={o.key === NO_GROUP ? 'KOL ที่ยังไม่ได้ถูกจัดเข้ากลุ่มไหน'
                                    : [o.products.join(', '), conceptOneLine(o.concept)].filter(Boolean).join(' · ')}
                                onClick={() => setListGroup(o.key)}>
                                {o.key === NO_GROUP ? 'ไม่ระบุกลุ่ม' : `กลุ่มที่ ${o.no}${o.concept ? ' · ' + conceptOneLine(o.concept) : ''}`} ({o.count})
                            </button>
                        ))}
                    </div>
                )}

                {/* ดูทีละ Platform — โชว์เมื่อเจ้านี้รับผิดชอบมากกว่า 1 Platform */}
                {myPlatforms.length > 1 && (
                    <div className="proc-platfilter ag-platfilter">
                        <span className="proc-platfilter-lbl">แพลตฟอร์ม:</span>
                        <button type="button" className={'proc-plat-chip' + (platFilter === 'all' ? ' on' : '')}
                            onClick={() => setPlatFilter('all')}>ทั้งหมด ({countPeople(subs)})</button>
                        {myPlatforms.map(p => (
                            <button type="button" key={p} className={'proc-plat-chip' + (platFilter === p ? ' on' : '')}
                                onClick={() => setPlatFilter(p)}>
                                {p} ({countPeople(subs.filter(s => s.platform === p))})
                            </button>
                        ))}
                    </div>
                )}

                {/* ตัวกรองสินค้า (เลือกได้หลายตัว) — แท็บ On Process มีตัวกรองของตัวเองในตาราง */}
                {tab === 'list' && subs.length > 0 && (
                    <ProductFilter options={productFilterOptions(platSubs, knownCodes, countPeople)}
                        value={prodFilter} onChange={setProdFilter} total={countPeople(platSubs)} />
                )}

                {/* ===== แท็บ Influencers List ===== */}
                {tab === 'list' && <>
                    {savedMsg && <div className="agency-saved">{savedMsg}</div>}

                    {adGroups.length > 0 ? (
                        <>
                            {/* เลือกดูทีละกลุ่ม — การ์ดกลุ่มอื่นซ่อน (เลขกลุ่มยังเป็นลำดับเดิม gi) · เลือก "ไม่ระบุกลุ่ม" = ซ่อนการ์ดกลุ่มจริงทั้งหมด */}
                            {adGroups.map((g, gi) => (
                                <GroupSection key={g.key || gi} token={token} group={g} gi={gi} subs={subs} onReload={load} onEdit={setEditSub} onDelete={deleteSub} onNote={saveNote} agencyName={info.agency_name} scope={scope} platFilter={platFilter} productFilter={prodFilter} knownCodes={knownCodes} onClearProductFilter={() => setProdFilter([])}
                                    onPickProduct={(code, add) => setProdFilter(v => pickProduct(v, code, add))}
                                    hidden={(curGroup !== 'all' && g.key !== curGroup) || (platFilter !== 'all' && !groupPlatsOf(g).includes(platFilter))} />
                            ))}
                            {/* เลือกกลุ่มจริงอยู่ = ไม่โชว์การ์ดไม่ระบุกลุ่ม · เลือก "ไม่ระบุกลุ่ม" = การ์ดนี้ต้องขึ้นเสมอ ไม่งั้นกรองสินค้าต่อจนไม่เหลือใครแล้วหน้าว่างสนิท */}
                            {(curGroup === NO_GROUP || (curGroup === 'all' && ungrouped.length > 0)) && (
                                <div className="agency-card">
                                    {/* นับเป็นคนให้ตรงกับชิป "ไม่ระบุกลุ่ม" (รายการข้างล่างยังแยกทีละคลิป จึงบอกจำนวนคลิปด้วยเมื่อไม่เท่ากัน) */}
                                    <h3>ไม่ระบุกลุ่ม ({countPeople(ungrouped)} คน{countPeople(ungrouped) !== ungrouped.length ? ` · ${ungrouped.length} คลิป` : ''}) <span className="dash-section-sub">รายชื่อที่ยังไม่ถูกจัดกลุ่ม</span></h3>
                                    {ungrouped.length > 0
                                        ? <div className="agency-list">{ungrouped.map(s => <SubItem key={s.id} s={s} onEdit={setEditSub} />)}</div>
                                        : <p className="empty" style={{ padding: '20px 0' }}>ไม่มีรายชื่อของสินค้าที่เลือก</p>}
                                </div>
                            )}
                            <p className="agency-note">เมื่อทีมคัดเลือกแล้ว สถานะจะเปลี่ยนเป็น "คัดเลือกแล้ว ✓" ที่นี่ทันที</p>
                        </>
                    ) : (
                        <>
                            {/* กรณีไม่มีกลุ่มสินค้า — ฟอร์มเดี่ยวแบบเดิม */}
                            <div className="agency-card">
                                <h3>เพิ่มรายชื่อ Influencer <span className="dash-section-sub">กรอกทีละแถว กด ✓ เพื่อบันทึก</span></h3>
                                {error && <div className="alert-error">{error}</div>}
                                {/* ยังไม่กดเพิ่มรายชื่อ = ไม่มีแถว จึงซ่อนหัวตารางไว้ด้วย ไม่ให้เหลือหัวตารางลอย ๆ */}
                                {entries.length > 0 && (
                                <div className="agency-tbl-scroll">
                                    <div className="agency-tbl">
                                        <div className="agency-tbl-head">
                                            <span>NAME</span><span>LINK ACCOUNT</span><span>PLATFORM</span><span>TIER</span><span>PRODUCT</span><span>AGENCY</span>
                                            <span className="ta-c">ACTION</span>
                                        </div>
                                        {entries.map((en, i) => {
                                            const miss = missingEntry(en);
                                            const lp = entryLinkProblem(en.platform, en.link_account);
                                            const lockName = nameFromLink(en.platform);
                                            const shownName = lockName ? entryAccountName(en.platform, en) : en.account_name;
                                            return (
                                            <div className={'agency-tbl-row' + (miss.length || lp ? ' incomplete' : '')} key={i}>
                                                <div className="atr-name">
                                                    <Avatar name={shownName || '?'} size={38} />
                                                    {lockName
                                                        // TikTok / Instagram / Lemon8: ชื่อมาจากลิงก์ — ช่องล็อก (8 ธ.ค. 2026 · แก้ชื่อทีหลังได้ที่ปุ่มแก้ไข)
                                                        ? <input value={shownName} readOnly className="name-from-link" tabIndex={-1}
                                                            placeholder="ใส่ลิงก์ → ชื่อขึ้นเอง" aria-label="ชื่อ Account (ขึ้นจาก Link Account)"
                                                            title="ชื่อ Account ขึ้นจาก Link Account (แก้ชื่อทีหลังได้ที่ปุ่มแก้ไข)" />
                                                        : <input value={en.account_name} onChange={e => updateEntry(i, 'account_name', e.target.value)} placeholder="ชื่อ Account" />}
                                                </div>
                                                <div className="atr-link">
                                                    <input type="url" value={en.link_account} onChange={e => updateEntryLink(i, e.target.value)}
                                                        placeholder={accountLinkPlaceholder(en.platform)} className={lp ? 'link-bad' : undefined}
                                                        aria-invalid={lp ? true : undefined} aria-describedby={lp ? 'ent-lw-' + i : undefined}
                                                        title={lp || (lockName ? 'ใส่ลิงก์หน้าโปรไฟล์ — ชื่อ Account ขึ้นจากลิงก์' : 'ใส่ลิงก์ช่องแล้วชื่อ Account ขึ้นให้เอง')} />
                                                    {lp && <small className="atr-link-warn" id={'ent-lw-' + i} role="alert" title={lp}>
                                                        ⚠ {entryLinkShort(en.platform, en.link_account)}<span className="sr-only"> — {lp}</span>
                                                    </small>}
                                                </div>
                                                <select value={en.platform} onChange={e => updateEntryPlatform(i, e.target.value)}>
                                                    <option value="">— เลือก —</option>
                                                    {PLATFORMS.map(p => <option key={p} value={p}>{p}</option>)}
                                                </select>
                                                <select value={en.tier} onChange={e => updateEntry(i, 'tier', e.target.value)}>
                                                    <option value="">— Tier —</option>
                                                    {TIERS.map(t => <option key={t} value={t}>{t}</option>)}
                                                </select>
                                                {formProducts.length > 0 ? (
                                                    <ProductMultiSelect value={en.product} options={formProducts} onChange={v => updateEntry(i, 'product', v)} placeholder="— Product —" />
                                                ) : (
                                                    <input value={en.product} onChange={e => updateEntry(i, 'product', e.target.value)} placeholder="Product" />
                                                )}
                                                {info.agency_name
                                                    ? <input value={info.agency_name} readOnly className="agency-locked" title="ชื่อเอเจนซี่ (จากลิงก์)" />
                                                    : <input value={en.agency} onChange={e => updateEntry(i, 'agency', e.target.value)} placeholder="KOL Contact" />}
                                                <div className="atr-action">
                                                    {/* กดบันทึกไม่ได้จนกว่าจะกรอกครบทุกช่อง + ลิงก์ตรง Platform — tooltip บอกว่าเหลือช่องไหน */}
                                                    <button type="button" className="atr-ok"
                                                        title={miss.length ? 'ยังกรอกไม่ครบ ขาด: ' + miss.join(', ') : lp ? 'Link Account: ' + lp : 'บันทึกรายชื่อนี้'}
                                                        disabled={en.saving || miss.length > 0 || !!lp} onClick={() => saveRow(i)}>✓</button>
                                                    <button type="button" className="atr-x" title="ลบแถว" onClick={() => removeEntry(i)}>×</button>
                                                </div>
                                            </div>
                                            );
                                        })}
                                    </div>
                                </div>
                                )}
                                <button type="button" className="agency-add-row" onClick={addEntry}><Icon name="plus" size={15} /> เพิ่มรายชื่อ</button>
                            </div>
                            <div className="agency-card">
                                <h3>รายชื่อที่ส่งแล้ว ({prodFilter.length ? `${countPeople(noGroupShown)} / ${countPeople(subs)}` : countPeople(subs)})</h3>
                                {subs.length === 0 ? (
                                    <p className="empty" style={{ padding: '20px 0' }}>ยังไม่มีรายชื่อ — เพิ่มด้านบนได้เลย</p>
                                ) : noGroupShown.length === 0 ? (
                                    <p className="empty" style={{ padding: '20px 0' }}>ไม่มีรายชื่อของสินค้าที่เลือก</p>
                                ) : (
                                    <div className="agency-list">{noGroupShown.map(s => <SubItem key={s.id} s={s} onEdit={setEditSub} />)}</div>
                                )}
                                <p className="agency-note">เมื่อทีมคัดเลือกแล้ว สถานะจะเปลี่ยนเป็น "คัดเลือกแล้ว ✓" ที่นี่ทันที</p>
                            </div>
                        </>
                    )}
                </>}

                {/* ===== แท็บ On Process (อัปเดตงาน) ===== */}
                {tab === 'process' && (
                    <div className="agency-card">
                        <h3>On Process <span className="dash-section-sub">อัปเดตงานของ KOL ที่ถูกคัดเลือกแล้ว</span></h3>
                        <StageCards subs={subs} value={stage} onChange={setStage} />
                        <OnProcessTable
                            subs={subs}
                            stage={stage} onClearStage={() => setStage('all')}
                            groups={adGroups}
                            conceptScope={g => agencyScopeOf(g, scope)}
                            scope={token}
                            directEdit
                            canRemark={user.role === 'agency'}
                            canDecide={user.role !== 'agency'}
                            putSubmission={(subId, payload) => api(`/agency/${token}/submissions/${subId}`, { method: 'PUT', body: payload })}
                            reload={load}
                        />
                    </div>
                )}
            </div>


            <AgencyReports token={token} reports={info.reports || []} onReload={load} />

            <ChatDock
                base={`/agency/${token}/messages`}
                imageBase={`/agency/${token}/messages`}
                streamPath={`/agency/${token}/stream`}
                side="agency"
                title="คุยกับทีม"
                subtitle={info.project_name}
            />

            {editSub && (
                <EditSubmissionModal
                    token={token}
                    sub={editSub}
                    groups={adGroups}
                    products={products}
                    agencyName={info.agency_name}
                    platformsFor={groupPlatsOf}
                    onClose={() => setEditSub(null)}
                    onSaved={() => { setEditSub(null); load(); setSavedMsg('✓ แก้ไขข้อมูลแล้ว'); setTimeout(() => setSavedMsg(''), 3000); }}
                />
            )}
        </div>
    );
}
