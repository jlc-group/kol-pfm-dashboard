import { useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.js';
import Icon from './Icon.jsx';
import DatePicker from './DatePicker.jsx';
import { useAuth } from '../auth/AuthContext.jsx';
import { fmtDate } from '../utils/date.js';
import { productLabel } from '../data/products.js';
import {
    REASONS, REASON_LABEL, LEAD_DAYS, isDay, addDays, daysBetween, earliestPost, todayTH, minEndDay,
    timelineInfo, productInfo, suggestedAnchor, pendingEtaOf
} from '../data/campaignTimeline.js';
const maxOf = (...ds) => ds.filter(isDay).sort().pop() || null;

// ===== ไทม์ไลน์ล็อก + สินค้าพร้อมส่ง ของแคมเปญ KOL (30 พ.ย. 2026) =====
// การ์ดในหน้าแคมเปญ + หน้าต่างเลื่อนไทม์ไลน์ / สินค้าพร้อมส่ง / ประวัติ — กติกาอยู่ที่ server/src/store/campaignTimeline.js (หน้าเว็บคิดสูตรเดียวกันไว้เตือนก่อนกด)
// ชื่อคนทำรายการ: ตั้งต้น = คนสร้างแคมเปญ · ชื่ออื่นต้องติ๊ก "ทำแทน" (ทีมใช้บัญชีร่วม ระบบรู้ได้แค่ชื่อที่เลือก)

const KIND_LABEL = { postpone: 'เลื่อนออก', pull_in: 'ดึงวันเข้ามา', extend_end: 'เปลี่ยนวันจบ', typo: 'แก้วันที่กรอกผิด' };
const fmtAt = iso => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }); };

// รายชื่อคนในทีม (ชื่อเล่น) สำหรับช่อง "ผู้ทำรายการ" — คนสร้างต้องอยู่ในรายการเสมอ
function useNames(creator) {
    const [names, setNames] = useState([]);
    useEffect(() => { api('/users/options').then(r => setNames((r.data || []).map(u => u.name))).catch(() => setNames([])); }, []);
    return useMemo(() => (creator && !names.includes(creator) ? [creator, ...names] : names), [names, creator]);
}

// ช่องชื่อผู้ทำรายการ + ติ๊กทำแทน (ใช้ทั้งเลื่อนไทม์ไลน์และสินค้าพร้อมส่ง)
function ActorField({ creator, names, value, onChange, onBehalf, setOnBehalf, idBase }) {
    const other = !!creator && value !== creator;
    return (
        <div className="field">
            <label htmlFor={idBase + '-by'}>ผู้ทำรายการ *</label>
            <select id={idBase + '-by'} value={value} onChange={e => { onChange(e.target.value); setOnBehalf(false); }}>
                <option value="">— เลือกชื่อ —</option>
                {names.map(n => <option key={n} value={n}>{n}{n === creator ? ' (คนสร้างแคมเปญ)' : ''}</option>)}
            </select>
            {other && value && (
                <label className="tl-behalf">
                    <input type="checkbox" checked={onBehalf} onChange={e => setOnBehalf(e.target.checked)} /> ทำแทน {creator} (คนสร้างแคมเปญ)
                </label>
            )}
        </div>
    );
}

// ---------------- เลื่อนไทม์ไลน์ ----------------
function PostponeModal({ project, hasPosted, onClose, onSaved, onStale }) {
    const { user } = useAuth();
    const isAdmin = user?.role === 'admin';
    const today = todayTH();
    const info = timelineInfo(project, today);
    const creator = project.creator || '';
    const names = useNames(creator);
    const oldStart = info.start, oldEnd = info.end;
    const [reasonType, setReasonType] = useState('');
    const [reason, setReason] = useState('');
    const [anchor, setAnchor] = useState(today);
    const [start, setStart] = useState(oldStart || '');
    const [end, setEnd] = useState(oldEnd || '');
    const [endTouched, setEndTouched] = useState(false);
    const [byName, setByName] = useState(creator);
    const [onBehalf, setOnBehalf] = useState(false);
    const [ov, setOv] = useState({ on: false, reason: '' });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const startLocked = hasPosted && !isAdmin;   // มีคลิปลงแล้ว = เปลี่ยนได้แค่วันจบ (admin เปลี่ยนได้)

    // เลื่อนออก = ตั้งวันเริ่มนับใหม่ · ดึงเข้า / กรอกวันผิด = คงวันเริ่มนับเดิม (ผลรีวิว: กรอกวันผิดไม่ใช่การเลื่อน)
    // ทุกกรณีวันเริ่มนับไม่ก่อนวันที่ของเข้าของสินค้าที่ยังไม่พร้อม (กติกาเดียวกับ server)
    const isTypo = reasonType === 'typo';
    const later = isDay(start) && isDay(oldStart) && start > oldStart;
    const postpone = later && !isTypo;
    const typoLater = later && isTypo;
    const pullIn = isDay(start) && isDay(oldStart) && start < oldStart;
    const pendingEta = pendingEtaOf(project);
    const anchorMin = maxOf(today, pendingEta);
    const effAnchor = postpone ? (isDay(anchor) ? anchor : anchorMin) : (maxOf(info.anchor || today, pendingEta));
    const earliest = earliestPost(effAnchor);
    const tooSoon = (postpone || pullIn || typoLater) && isDay(start) && start < earliest;
    const pastPull = pullIn && isDay(start) && start <= today;
    const anchorEarly = postpone && isDay(anchor) && !!pendingEta && anchor < pendingEta;
    const needOverride = tooSoon || pastPull || anchorEarly;
    const ovOk = isAdmin && ov.on && ov.reason.trim().length >= 5;
    const ovOn = isAdmin && ov.on;
    // วันจบเลื่อนตามวันลงคลิปเท่ากัน จนกว่าจะแก้วันจบเอง
    const moveStart = v => {
        setStart(v);
        if (!endTouched && isDay(v) && isDay(oldStart) && isDay(oldEnd)) setEnd(addDays(oldEnd, daysBetween(oldStart, v)));
    };
    // เลือกเหตุผล = ตั้งวันเริ่มนับที่แนะนำ · ไม่ย้ายวันลงคลิปเอง ยกเว้นผู้ใช้เลื่อนวันลงคลิปออกไว้แล้วแต่ยังไม่ถึงวันเร็วสุด
    // (ผลรีวิว: เดิมเลือกเหตุผลแล้ววันลงคลิปถูกดันออกเอง — แก้แค่วันจบ / ดึงเข้าแทบทำไม่ได้)
    const pickReason = rt => {
        setReasonType(rt);
        if (startLocked) return;
        const a = suggestedAnchor(project, rt, today);
        setAnchor(a);
        const willPostpone = rt !== 'typo' && isDay(start) && isDay(oldStart) && start > oldStart;
        const e = earliestPost(a);
        if (willPostpone && !ovOn && start < e) moveStart(e);
    };
    const pickAnchor = a => {
        setAnchor(a);
        const e = isDay(a) ? earliestPost(a) : null;
        if (e && !ovOn && isDay(start) && start < e) moveStart(e);
    };

    const problems = [];
    if (!reasonType) problems.push('เลือกเหตุผล');
    if (reason.trim().length < 5) problems.push('เขียนรายละเอียดอย่างน้อย 5 ตัวอักษร');
    if (!isDay(start) || !isDay(end)) problems.push('ใส่วันลงคลิปและวันจบ');
    else if (end < start) problems.push('วันจบต้องไม่ก่อนวันลงคลิป');
    if (start === oldStart && end === oldEnd) problems.push('วันที่ยังเหมือนเดิม');
    if (postpone && (!isDay(anchor) || anchor < today)) problems.push('วันเริ่มนับใหม่ต้องไม่ก่อนวันนี้');
    if (anchorEarly && !ovOk) problems.push(`วันเริ่มนับใหม่ต้องไม่ก่อนวันที่ของเข้า ${fmtDate(pendingEta)} (ของเข้าแล้ว = อัปเดตสินค้าพร้อมส่งก่อน)`);
    if (pastPull && !ovOk) problems.push('ดึงวันลงคลิปเข้ามาได้แค่วันหลังจากวันนี้');
    if (tooSoon && !ovOk) problems.push(`วันลงคลิปต้องไม่ก่อน ${fmtDate(earliest)} (KOL ต้องมีเวลา ${LEAD_DAYS} วัน)`);
    if (ov.on && isAdmin && needOverride && !ovOk) problems.push('ใส่เหตุผลที่ข้ามกติกา (อย่างน้อย 5 ตัวอักษร)');
    if (!byName) problems.push('เลือกชื่อผู้ทำรายการ');
    else if (creator && byName !== creator && !onBehalf) problems.push(`ติ๊ก "ทำแทน ${creator}"`);

    async function save() {
        if (problems.length) { setError(problems.join(' · ')); return; }
        setSaving(true); setError('');
        try {
            const body = {
                from: { start: oldStart, end: oldEnd }, to: { start, end },
                reason_type: reasonType, reason: reason.trim(), by_name: byName, on_behalf: onBehalf
            };
            if (postpone) body.anchor_date = anchor;
            if (needOverride && ovOk) body.override = { reason: ov.reason.trim() };
            const res = await api(`/projects/${project.id}/timeline`, { method: 'POST', body });
            onSaved(res.data);
        } catch (e) {
            // 409 = มีคนเลื่อนไปก่อนระหว่างที่เปิดอยู่ → โหลดค่าล่าสุดให้ (ค่าเดิมในหน้าต่างอัปเดตตาม) แล้วให้ตรวจแล้วกดใหม่ (ผลรีวิว)
            setError(e.status === 409 ? e.message + ' (โหลดค่าล่าสุดให้แล้ว — ตรวจวันแล้วกดยืนยันอีกครั้ง)' : e.message);
            setSaving(false);
            if (e.status === 409 && onStale) onStale();
        }
    }
    const work = isDay(start) ? daysBetween(effAnchor, start) : null;

    return (
        <div className="modal-backdrop">
            <div className="modal tl-modal" role="dialog" aria-modal="true" aria-labelledby="tl-pp-title" onClick={e => e.stopPropagation()}>
                <div className="modal-head">
                    <h3 id="tl-pp-title">เลื่อนไทม์ไลน์</h3>
                    <button type="button" className="modal-x" onClick={onClose} disabled={saving} aria-label="ปิด">×</button>
                </div>
                <p className="tl-now">ตอนนี้: KOL ลงคลิป <b>{fmtDate(oldStart)}</b> → จบ <b>{fmtDate(oldEnd)}</b></p>
                {error && <div className="alert-error">{error}</div>}
                <div className="field">
                    <label>เหตุผล *</label>
                    <div className="tl-reasons" role="radiogroup" aria-label="เหตุผลที่เลื่อน">
                        {REASONS.map(r => (
                            <button type="button" key={r} role="radio" aria-checked={reasonType === r}
                                className={'tl-reason' + (reasonType === r ? ' on' : '')} onClick={() => pickReason(r)}>{REASON_LABEL[r]}</button>
                        ))}
                    </div>
                    <textarea rows={2} value={reason} maxLength={500} onChange={e => setReason(e.target.value)}
                        placeholder={reasonType === 'product' ? 'เช่น JNP2 ล็อตใหม่เข้าคลัง 12 ธ.ค.' : 'รายละเอียดของเหตุผล'} aria-label="รายละเอียดเหตุผล" />
                </div>
                {startLocked && <p className="tl-warn">มี KOL ลงคลิปแล้ว — เปลี่ยนได้แค่วันจบแคมเปญ (เปลี่ยนวันลงคลิปต้องให้ admin)</p>}
                <div className="field-row tl-dates">
                    {postpone && (
                        <div className="field">
                            <label>เริ่มนับใหม่ <span className="dash-section-sub">{reasonType === 'product' ? 'วันที่ของเข้า' : 'วันที่พร้อมเริ่มงาน'}</span></label>
                            <DatePicker value={anchor} min={ovOn ? today : anchorMin} onChange={pickAnchor} />
                            {pendingEta && pendingEta > today && <span className="field-hint">ของยังไม่พร้อม — เร็วสุด {fmtDate(pendingEta)}</span>}
                        </div>
                    )}
                    <div className="field">
                        <label>วันลงคลิปใหม่</label>
                        <DatePicker value={start} disabled={startLocked} onChange={moveStart}
                            min={postpone && !(isAdmin && ov.on) ? earliest : ''} />
                        {(postpone || pullIn || typoLater) && <span className="field-hint">เร็วสุด {fmtDate(earliest)}</span>}
                    </div>
                    <div className="field">
                        <label>วันจบใหม่</label>
                        <DatePicker value={end} min={isDay(start) ? start : ''} onChange={v => { setEnd(v); setEndTouched(true); }} />
                    </div>
                </div>
                {work !== null && (postpone || pullIn || typoLater) && (
                    <div className={'tl-preview' + (work < LEAD_DAYS ? ' bad' : '')}>KOL มีเวลาทำงาน {work} วัน นับจาก {fmtDate(effAnchor)}</div>
                )}
                {/* admin ข้ามกติกาได้ (ผลรีวิว: เดิมช่องนี้ไม่ขึ้นเพราะปฏิทินกดวันก่อนวันเร็วสุดไม่ได้) — ติ๊กแล้วปฏิทินเลือกได้ทุกวัน */}
                {isAdmin && !startLocked && (postpone || pullIn || typoLater || needOverride || ov.on) && (
                    <div className="tl-override">
                        <label className="tl-override-check"><input type="checkbox" checked={ov.on} onChange={e => setOv(o => ({ ...o, on: e.target.checked }))} /> ข้ามกติกา 3 สัปดาห์ (admin)</label>
                        {ov.on && <input className="tl-override-reason" value={ov.reason} maxLength={500} onChange={e => setOv(o => ({ ...o, reason: e.target.value }))} placeholder="เหตุผลที่ต้องข้ามกติกา" aria-label="เหตุผลที่ข้ามกติกา" />}
                    </div>
                )}
                <ActorField creator={creator} names={names} value={byName} onChange={setByName} onBehalf={onBehalf} setOnBehalf={setOnBehalf} idBase="tl-pp" />
                {/* เหตุผลที่ยังกดยืนยันไม่ได้ — โชว์บนจอ (ไม่ซ่อนแค่ใน title · ผลรีวิว) */}
                {problems.length > 0 && !saving && <div className="form-missing-hint" aria-live="polite">⚠️ {problems.join(' · ')}</div>}
                <div className="modal-actions">
                    <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>ยกเลิก</button>
                    <button type="button" className="btn-primary" onClick={save} disabled={saving || problems.length > 0}
                        title={problems.length ? problems.join(' · ') : undefined}>{saving ? 'กำลังบันทึก...' : 'ยืนยันเลื่อน'}</button>
                </div>
            </div>
        </div>
    );
}

// ---------------- สินค้าพร้อมส่ง ----------------
function ProductModal({ project, onClose, onSaved }) {
    const today = todayTH();
    const creator = project.creator || '';
    const names = useNames(creator);
    const info = productInfo(project, today);
    const init = useMemo(() => Object.fromEntries(info.rows.map(r => [r.code, { status: r.status || '', eta: r.eta || '', note: r.note || '' }])), [project]); // eslint-disable-line react-hooks/exhaustive-deps
    const [rows, setRows] = useState(init);
    const [byName, setByName] = useState(creator);
    const [onBehalf, setOnBehalf] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const set = (code, patch) => setRows(m => ({ ...m, [code]: { ...m[code], ...patch } }));
    const changed = Object.keys(rows).filter(c => {
        const a = rows[c], b = init[c];
        return a.status !== b.status || (a.status === 'pending' && a.eta !== b.eta) || (a.note || '') !== (b.note || '');
    });
    const problems = [];
    if (!changed.length) problems.push('ยังไม่ได้เปลี่ยนอะไร');
    changed.forEach(c => {
        const r = rows[c];
        if (r.status !== 'ready' && r.status !== 'pending') problems.push(`${c}: เลือกพร้อม / ไม่พร้อม`);
        else if (r.status === 'pending' && (!isDay(r.eta) || r.eta < today)) problems.push(`${c}: ใส่วันที่คาดว่าของจะเข้า (ไม่ก่อนวันนี้)`);
    });
    if (!byName) problems.push('เลือกชื่อผู้ทำรายการ');
    else if (creator && byName !== creator && !onBehalf) problems.push(`ติ๊ก "ทำแทน ${creator}"`);
    // ของที่ยังไม่พร้อมเข้าช้าเกินไป = KOL มีเวลาไม่ถึง 21 วันก่อนวันลงคลิป → ควรเลื่อนไทม์ไลน์
    const late = Object.entries(rows).filter(([, r]) => r.status === 'pending' && isDay(r.eta) && project.start_date && earliestPost(r.eta) > String(project.start_date).slice(0, 10)).map(([c]) => c);

    async function save() {
        if (problems.length) { setError(problems.join(' · ')); return; }
        setSaving(true); setError('');
        try {
            const items = Object.fromEntries(changed.map(c => [c, { status: rows[c].status, eta: rows[c].status === 'pending' ? rows[c].eta : null, note: rows[c].note || null }]));
            const res = await api(`/projects/${project.id}/product-check`, { method: 'PUT', body: { items, by_name: byName, on_behalf: onBehalf } });
            onSaved(res.data);
        } catch (e) { setError(e.message); setSaving(false); }
    }

    return (
        <div className="modal-backdrop">
            <div className="modal tl-modal" role="dialog" aria-modal="true" aria-labelledby="tl-pc-title" onClick={e => e.stopPropagation()}>
                <div className="modal-head">
                    <h3 id="tl-pc-title">สินค้าพร้อมส่งให้ KOL</h3>
                    <button type="button" className="modal-x" onClick={onClose} disabled={saving} aria-label="ปิด">×</button>
                </div>
                {error && <div className="alert-error">{error}</div>}
                {info.codes.length === 0 ? <p className="muted">แคมเปญนี้ยังไม่มีสินค้า</p> : (
                    <div className="tl-ready-list">
                        {info.codes.map(code => {
                            const r = rows[code] || {};
                            return (
                                <div className={'tl-ready-row' + (r.status ? '' : ' need')} key={code}>
                                    <span className="tl-ready-code" title={productLabel(code)}><b>{code}</b> {productLabel(code).replace(code + ' - ', '')}</span>
                                    <div className="tl-ready-opts" role="radiogroup" aria-label={`ความพร้อมของ ${code}`}>
                                        <label className={'tl-ready-opt' + (r.status === 'ready' ? ' on ok' : '')}>
                                            <input type="radio" name={'pc-' + code} checked={r.status === 'ready'} onChange={() => set(code, { status: 'ready' })} /> พร้อมส่งแล้ว
                                        </label>
                                        <label className={'tl-ready-opt' + (r.status === 'pending' ? ' on wait' : '')}>
                                            <input type="radio" name={'pc-' + code} checked={r.status === 'pending'} onChange={() => set(code, { status: 'pending' })} /> ยังไม่พร้อม
                                        </label>
                                        {r.status === 'pending' && (
                                            <span className="tl-ready-eta">ของเข้า <DatePicker value={r.eta || ''} min={today} onChange={v => set(code, { eta: v })} placeholder="วันที่คาดว่าของจะเข้า" /></span>
                                        )}
                                    </div>
                                    <input className="tl-ready-note" value={r.note || ''} maxLength={300} onChange={e => set(code, { note: e.target.value })}
                                        placeholder="หมายเหตุ (ถ้ามี)" aria-label={`หมายเหตุของ ${code}`} />
                                </div>
                            );
                        })}
                    </div>
                )}
                {info.codes.length > 1 && (
                    <button type="button" className="btn-ghost tl-ready-all" onClick={() => setRows(m => Object.fromEntries(Object.keys(m).map(c => [c, { ...m[c], status: 'ready' }])))}>✓ พร้อมส่งทุกตัว</button>
                )}
                {late.length > 0 && (
                    <p className="tl-warn">{late.join(', ')} เข้าช้าเกินไป — นับ 21 วันจากวันที่ของเข้าแล้วเลยวันลงคลิป {fmtDate(project.start_date)} · บันทึกแล้วกด "เลื่อนไทม์ไลน์" ต่อ</p>
                )}
                <ActorField creator={creator} names={names} value={byName} onChange={setByName} onBehalf={onBehalf} setOnBehalf={setOnBehalf} idBase="tl-pc" />
                {problems.length > 0 && !saving && <div className="form-missing-hint" aria-live="polite">⚠️ {problems.join(' · ')}</div>}
                <div className="modal-actions">
                    <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>ยกเลิก</button>
                    <button type="button" className="btn-primary" onClick={save} disabled={saving || problems.length > 0}
                        title={problems.length ? problems.join(' · ') : undefined}>{saving ? 'กำลังบันทึก...' : 'บันทึก'}</button>
                </div>
            </div>
        </div>
    );
}

// ---------------- ประวัติ ----------------
function HistoryModal({ project, onClose }) {
    const info = timelineInfo(project);
    const pinfo = productInfo(project);
    const list = [...info.changes].reverse();
    return (
        <div className="modal-backdrop" onClick={onClose}>
            <div className="modal tl-modal" role="dialog" aria-modal="true" aria-labelledby="tl-hi-title" onClick={e => e.stopPropagation()}>
                <div className="modal-head">
                    <h3 id="tl-hi-title">ประวัติไทม์ไลน์</h3>
                    <button type="button" className="modal-x" onClick={onClose} aria-label="ปิด">×</button>
                </div>
                <ul className="tl-history">
                    {list.map(c => (
                        <li key={c.n}>
                            <div className="tl-h-head"><b>{KIND_LABEL[c.kind] || 'เปลี่ยน'}</b> · {fmtAt(c.at)} · โดย {c.by_name}{c.on_behalf && project.creator ? ` ทำแทน ${project.creator}` : ''}</div>
                            <div className="tl-h-dates">
                                {c.from.start !== c.to.start && <span>ลงคลิป {fmtDate(c.from.start)} → <b>{fmtDate(c.to.start)}</b></span>}
                                {c.from.end !== c.to.end && <span>จบ {fmtDate(c.from.end)} → <b>{fmtDate(c.to.end)}</b></span>}
                                {c.kind === 'postpone' && c.anchor_date && <span>เริ่มนับใหม่ {fmtDate(c.anchor_date)}</span>}
                            </div>
                            <div className="tl-h-why">{REASON_LABEL[c.reason_type] || ''} — {c.reason}</div>
                            {c.override && <div className="tl-h-ov">admin ข้ามกติกา 3 สัปดาห์: {c.override.reason}</div>}
                        </li>
                    ))}
                    {info.locked && <li className="tl-h-origin">
                        <div className="tl-h-head"><b>{info.legacy ? 'ล็อกไทม์ไลน์ (แคมเปญเดิม)' : 'สร้างแคมเปญ + ล็อกไทม์ไลน์'}</b>{info.createdDay ? ` · วันที่ 0 = ${fmtDate(info.createdDay)}` : ''}</div>
                        {info.original && <div className="tl-h-dates"><span>ลงคลิป <b>{fmtDate(info.original.start)}</b></span><span>จบ <b>{fmtDate(info.original.end)}</b></span></div>}
                        {info.override && <div className="tl-h-ov">admin ข้ามกติกา 3 สัปดาห์: {info.override.reason}</div>}
                        {info.short && <div className="tl-h-ov">งานสั้น (จบก่อน 1 เดือน): {info.short.note}</div>}
                    </li>}
                </ul>
                {pinfo.log.length > 0 && (
                    <>
                        <div className="tl-h-sub">สินค้าพร้อมส่ง</div>
                        <ul className="tl-history tl-history-pc">
                            {[...pinfo.log].reverse().map((l, i) => (
                                <li key={i}><div className="tl-h-head">{fmtAt(l.at)} · โดย {l.by_name}{l.on_behalf && project.creator ? ` ทำแทน ${project.creator}` : ''}</div><div>{l.text}</div></li>
                            ))}
                        </ul>
                    </>
                )}
            </div>
        </div>
    );
}

// ---------------- การ์ดในหน้าแคมเปญ ----------------
export default function CampaignTimeline({ project, hasPosted = false, onChanged }) {
    const today = todayTH();
    const info = timelineInfo(project, today);
    const pinfo = productInfo(project, today);
    const [modal, setModal] = useState(null);   // 'postpone' | 'product' | 'history'
    const [locking, setLocking] = useState(false);
    const done = data => { setModal(null); if (onChanged) onChanged(data); };
    const closed = project.status === 'Completed' || project.status === 'Cancelled';

    async function lockLegacy() {
        if (!window.confirm(`ล็อกไทม์ไลน์ของแคมเปญนี้?\nKOL ลงคลิป ${fmtDate(info.start)} → จบ ${fmtDate(info.end)}\nหลังล็อก เปลี่ยนวันต้องกด "เลื่อนไทม์ไลน์" และใส่เหตุผล (ปลดล็อกไม่ได้)`)) return;
        setLocking(true);
        try { const res = await api(`/projects/${project.id}/timeline/lock`, { method: 'POST' }); done(res.data); }
        catch (e) { alert(e.message); }
        finally { setLocking(false); }
    }

    const pState = {
        none: { cls: 'muted', text: 'สินค้า: ยังไม่ได้บอก' },
        unknown: { cls: 'warn', text: `สินค้า: ยังไม่ได้บอก ${pinfo.unknown.length} รายการ` },
        pending: { cls: pinfo.tooLate.length ? 'bad' : 'warn', text: `สินค้า: ยังไม่พร้อม ${pinfo.pending.length} รายการ` },
        ready: { cls: 'ok', text: 'สินค้าพร้อมส่งครบ' }
    }[pinfo.state];
    const dtp = info.daysToPost;

    return (
        <div className="panel tl-card">
            <div className="tl-card-head">
                <span className="tl-card-title"><Icon name="calendar" size={16} /> ไทม์ไลน์</span>
                {info.locked
                    ? <span className="tl-chip ok">🔒 ล็อกแล้ว</span>
                    : <span className="tl-chip muted" title="แคมเปญนี้สร้างก่อนมีไทม์ไลน์ล็อก (30 พ.ย. 2026)">ยังไม่ล็อก (แคมเปญเดิม)</span>}
                {info.locked && info.postponeCount > 0 && <span className="tl-chip warn">เลื่อนแล้ว {info.postponeCount} ครั้ง</span>}
                {pinfo.codes.length > 0 && <span className={'tl-chip ' + pState.cls}>📦 {pState.text}</span>}
            </div>
            <div className="tl-card-dates">
                <div>
                    <div className="tl-k">สร้างเมื่อ{info.locked ? ' (วันที่ 0)' : ''}</div>
                    <div className="tl-v">{fmtDate(info.createdDay || (Number.isNaN(Date.parse(project.created_at || '')) ? '' : todayTH(Date.parse(project.created_at))))}{project.creator ? <span className="tl-by"> · โดย {project.creator}</span> : ''}</div>
                </div>
                <div>
                    <div className="tl-k">KOL ลงคลิปได้</div>
                    <div className="tl-v">{fmtDate(info.start)}{info.original && info.original.start !== info.start && <s className="tl-old">{fmtDate(info.original.start)}</s>}</div>
                    {dtp !== null && <div className={'tl-days' + (dtp < 0 ? ' past' : dtp < 7 ? ' soon' : '')}>{dtp > 0 ? `อีก ${dtp} วัน` : dtp === 0 ? 'วันนี้' : 'เริ่มลงคลิปแล้ว'}</div>}
                </div>
                <div>
                    <div className="tl-k">จบแคมเปญ</div>
                    <div className="tl-v">{fmtDate(info.end)}{info.original && info.original.end !== info.end && <s className="tl-old">{fmtDate(info.original.end)}</s>}</div>
                </div>
                {info.locked && info.workDays !== null && (
                    <div>
                        <div className="tl-k">KOL มีเวลาทำงาน</div>
                        <div className={'tl-v' + (info.workDays < LEAD_DAYS ? ' bad' : '')}>{info.workDays} วัน{info.anchor && info.anchor !== info.createdDay ? <span className="tl-by"> · นับจาก {fmtDate(info.anchor)}</span> : ''}</div>
                    </div>
                )}
            </div>
            {/* เตือน: ของเข้าช้ากว่าที่ KOL จะมีเวลา 21 วัน · เลยวันที่คาดว่าของเข้าแล้วยังไม่อัปเดต · แคมเปญที่ล็อกโดยมีเวลาไม่ถึง 3 สัปดาห์ */}
            {pinfo.tooLate.length > 0 && (
                <div className="tl-alert bad">
                    {pinfo.tooLate.map(r => `${r.code} คาดว่าของเข้า ${fmtDate(r.eta)}`).join(' · ')} — นับ 21 วันแล้วเลยวันลงคลิป {fmtDate(info.start)} ควรเลื่อนไทม์ไลน์
                    {info.locked && !closed && <button type="button" className="tl-alert-btn" onClick={() => setModal('postpone')}>เลื่อนไทม์ไลน์</button>}
                </div>
            )}
            {pinfo.overdue.length > 0 && (
                <div className="tl-alert warn">เลยวันที่คาดว่าของจะเข้าแล้ว: {pinfo.overdue.map(r => `${r.code} (${fmtDate(r.eta)})`).join(', ')} — อัปเดตว่าของเข้าแล้ว หรือใส่วันใหม่</div>
            )}
            {info.locked && info.workDays !== null && info.workDays < LEAD_DAYS && (
                <div className="tl-alert warn">KOL มีเวลาไม่ถึง 3 สัปดาห์{info.legacy ? ' (แคมเปญสร้างก่อนมีกติกา)' : info.override ? ` (admin ข้ามกติกา: ${info.override.reason})` : ''}</div>
            )}
            {/* งานสั้นตอนสร้าง — โชว์เฉพาะตอนวันจบปัจจุบันยังไม่ถึง 1 เดือน (เลื่อนวันจบออกไปแล้ว = ดูหมายเหตุเดิมได้ในประวัติ) */}
            {info.locked && info.short && isDay(info.start) && isDay(info.end) && info.end < minEndDay(info.start) && (
                <div className="tl-short-note">⏱ งานสั้น (จบก่อน 1 เดือน) — {info.short.note}</div>
            )}
            <div className="tl-actions">
                {info.locked && !closed && <button type="button" className="btn-ghost" onClick={() => setModal('postpone')}><Icon name="calendar" size={14} /> เลื่อนไทม์ไลน์</button>}
                {!info.locked && isDay(info.start) && isDay(info.end) && !closed && (
                    <button type="button" className="btn-ghost" onClick={lockLegacy} disabled={locking}>🔒 ล็อกไทม์ไลน์</button>
                )}
                {pinfo.codes.length > 0 && !closed && <button type="button" className="btn-ghost" onClick={() => setModal('product')}>📦 สินค้าพร้อมส่ง</button>}
                {(info.locked || pinfo.log.length > 0) && (
                    <button type="button" className="btn-ghost" onClick={() => setModal('history')}><Icon name="history" size={14} /> ประวัติ ({info.changes.length + (info.locked ? 1 : 0)})</button>
                )}
            </div>
            {modal === 'postpone' && <PostponeModal project={project} hasPosted={hasPosted} onClose={() => setModal(null)} onSaved={done} onStale={() => onChanged && onChanged()} />}
            {modal === 'product' && <ProductModal project={project} onClose={() => setModal(null)} onSaved={done} />}
            {modal === 'history' && <HistoryModal project={project} onClose={() => setModal(null)} />}
        </div>
    );
}
