import Icon from './Icon.jsx';
import ProductChips from './ProductChips.jsx';
import ConceptLines from './ConceptLines.jsx';
import { clipCountFor, clipsFor, quotaOf, hasOwnConcepts, groupNoGencode, conceptOneLine } from '../data/adGroups.js';
import { clipCount } from '../data/clips.js';
import { productLabel } from '../data/products.js';

// จำนวนคลิปของกลุ่มในขอบเขต Platform ที่ผู้ดูเห็น — ใช้ทั้งหน้าเอเจนซี่ (GroupSection) และแท็บรายชื่อฝั่งทีม (ProjectDetail)
// คิดที่เดียวกัน ตัวเลข "× N คลิป = T คลิป" สองฝั่งจะได้ไม่เพี้ยนกัน
// perClip = 1 คนทำกี่ Content (ต่าง Platform ตั้งไม่เท่ากันได้ → 0 = ไม่เท่ากัน ไม่ต้องโชว์ตัวคูณ)
// clips = ผลรวม (คนที่ต้องการ × Content ต่อคน) ของแต่ละ Platform · contentType = ตัวกรอง Content Type ของฝั่งทีม (null = ทุกอัน)
export function groupClipNeed(group, platforms = [], contentType = null) {
    const perHead = [...new Set(platforms.map(p => clipCountFor(group, p)))];
    const perClip = perHead.length === 1 ? perHead[0] : (perHead.length ? 0 : clipCount(group));
    const clips = platforms.reduce((s, p) => s + quotaOf(group, p, contentType) * clipCountFor(group, p), 0);
    return { perClip, clips };
}

// หัวการ์ดกลุ่ม "ต้องการกี่คน / ส่งแล้วกี่คน" — หน้าตาเดียวกันทั้งหน้าเอเจนซี่และแท็บรายชื่อฝั่งทีม
// ตัวเลขทุกตัวคิดมาจากหน้าที่เรียกใช้ตามขอบเขตของตัวเอง (เอเจนซี่เห็นเฉพาะ Platform ที่รับผิดชอบ ทีมเห็นทุก Platform ตามตัวกรอง)
// ตัวนี้แค่วาด — แก้หน้าตาที่นี่ที่เดียว สองหน้าจะไม่ต่างกัน
// products / platforms = สินค้า / Platform ในขอบเขต (ใช้กับ Concept ต่อสินค้าด้วย)
// need / needClips = ต้องการกี่คน / กี่คลิป · sent / sentClips = ส่งแล้วกี่คน / กี่คลิป
// progExtra = บรรทัดเสริมใต้ตัวเลขด้านขวา (ฝั่งทีมใช้โชว์ "คัดเลือกแล้ว" — เอเจนซี่ไม่มี)
// productNeeds = จำนวน KOL แยกต่อสินค้า (productKolProgress) ของ Platform ในขอบเขต — [] = ไม่มีบล็อกไหนแยก ไม่ต้องโชว์
// onPickProduct(code, add) / pickedProducts = กดรหัสสินค้าที่หัวกลุ่มเพื่อกรองรายชื่อตามสินค้า (ตัวกรองสินค้าของแท็บนั้น · 21 ต.ค. 2026)
export default function GroupNeedHead({ group, gi, products = [], platforms = [], need = 0, perClip = 1, needClips = 0, sent = 0, sentClips = 0, progExtra = null, productNeeds = [], onPickProduct, pickedProducts = [] }) {
    // ชื่อคลิปตั้งแยกต่อ Platform — group.clips เก็บแค่ของ Platform แรก (server ก็ห้ามอ่านตรง ๆ) จึงอ่านของ Platform ในขอบเขต
    // โชว์เฉพาะตอนทุก Platform ในขอบเขตใช้ชุดชื่อเดียวกัน ไม่งั้นจะบอกชื่อคลิปของอีก Platform ผิด ๆ
    const lists = (platforms.length ? platforms.map(p => clipsFor(group, p)) : [group.clips || []])
        .map(l => (l || []).map(c => String(c || '').trim()).filter(Boolean));
    const clipNames = lists.every(l => l.join('\n') === lists[0].join('\n')) ? lists[0] : [];
    return (
        <>
            <div className="ag-group-head">
                <div>
                    <span className="ag-group-no">กลุ่มที่ {gi + 1} <span className="adg-count">({products.length} สินค้า)</span></span>
                    {/* Concept แยกต่อสินค้า — บรีฟ KOL ตามสินค้าของแต่ละคนได้ (เฉพาะสินค้าในขอบเขตที่เห็น)
                        อยู่ใต้ "กลุ่มที่" ทันที (ผู้ใช้สั่ง 8 ต.ค. 2026 — เดิมอยู่ใต้จำนวน KOL ต่อสินค้า) */}
                    {hasOwnConcepts(group, products, platforms)
                        ? <div className="ag-concept-top">📝 Concept ตามสินค้า<ConceptLines group={group} products={products} platforms={platforms} className="ag" /></div>
                        : group.concept && <div className="ag-concept-top">📝 Concept: <b>{conceptOneLine(group.concept)}</b></div>}
                    {/* เป้าจำนวนคน/คลิป อยู่ที่หัวกลุ่ม — เดิมอยู่ในแถบงบ ซึ่งบัญชีเอเจนซี่ไม่เห็นแล้ว */}
                    {need > 0 && (
                        <div className="ag-group-need">
                            ต้องการ {need} คน
                            {perClip > 1 && <span className="ag-clip-note"> × {perClip} คลิป = {needClips} คลิป</span>}
                        </div>
                    )}
                    {/* ทีมแยกจำนวน KOL ต่อสินค้า — บอกว่าแต่ละสินค้าต้องการกี่คน คัดเลือกแล้วกี่คน (นับเฉพาะคนที่ทีมคัดเลือกแล้ว · 8 ธ.ค. 2026)
                        ชุดสินค้า (รีวิวรวมในคลิปเดียว) = 1 รายการ "L8A + L8B ต้องการ 3 คน · คัดเลือกแล้ว 1 คน" (คนที่มีรหัสไหนของชุดก็นับ 1 ครั้ง)
                        คัดเลือกเกินโควตาของสินค้า = ขึ้นสีแดงให้เห็น แต่ไม่ได้ห้าม · หลาย Platform ในขอบเขต = บอกชื่อ Platform นำหน้า */}
                    {productNeeds.length > 0 && (
                        <div className="ag-pkol">
                            <div className="ag-pkol-lbl">👥 จำนวน KOL ต่อสินค้า</div>
                            {productNeeds.map(p => (
                                <div className="ag-pkol-plat" key={p.platform}>
                                    {platforms.length > 1 && <span className="ag-pkol-pf">📱 {p.platform}</span>}
                                    {p.rows.map(r => (
                                        <span className={'ag-pkol-row' + (r.over ? ' over' : r.full ? ' full' : '')} key={r.code}
                                            title={(r.codes || [r.code]).map(productLabel).join(' + ') + (r.codes && r.codes.length > 1 ? ' (รีวิวรวมในคลิปเดียว)' : '')
                                                + (r.over ? ` — คัดเลือกเกินโควตาของสินค้านี้ ${r.sent - r.need} คน` : '')}>
                                            {/* "คัดเลือกแล้ว N คน" (ผู้ใช้สั่ง 8 ธ.ค. 2026 — เดิม "ส่งแล้ว N" นับรวมคนรอคัดเลือก) · นับเฉพาะคนที่คัดเลือกแล้ว (productKolProgress) */}
                                            <b>{r.code}</b> ต้องการ {r.need} คน · คัดเลือกแล้ว {r.sent} คน{r.over ? ` (เกิน ${r.sent - r.need})` : r.full ? ' ✓' : ''}
                                        </span>
                                    ))}
                                </div>
                            ))}
                        </div>
                    )}
                    {/* ทีมตั้ง "-" ในฟอร์มแคมเปญ — บอกตั้งแต่หัวกลุ่มว่าไม่ต้องหา Gencode มากรอก */}
                    {groupNoGencode(group) && <div className="ag-concept-top">กลุ่มนี้ไม่ต้องใช้ Gencode</div>}
                    <div style={{ marginTop: 8 }}>
                        <ProductChips products={products} onPick={onPickProduct} picked={pickedProducts} />
                    </div>
                </div>
                <div className="ag-group-prog">
                    <div className="ag-group-prog-num">{sent}<span>/{need}</span></div>
                    <div className="ag-group-prog-lbl">คน · ส่งแล้ว / ต้องการ</div>
                    {perClip > 1 && <div className="ag-group-prog-clip">{sentClips}/{needClips} คลิป</div>}
                    {progExtra}
                </div>
            </div>

            {group.brief && <a className="brief-link ag-group-brief" href={group.brief} target="_blank" rel="noreferrer"><Icon name="eye" size={14} /> เปิดบรีฟกลุ่มนี้</a>}
            {clipNames.length > 1 && <div className="ag-clip-names">🎬 ต้องส่ง {clipNames.join(' · ')}</div>}
        </>
    );
}
