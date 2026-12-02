/**
 * ads + adsSync (PostgreSQL)
 * ย้ายมาจาก jsonStore.js บรรทัด 1477-1643 — ตรรกะเดิมทุกบรรทัด เปลี่ยนแค่ที่มาของข้อมูล
 *
 * • adsSync.apply — เขียนจริงลงตาราง submissions ใน transaction เดียว (สำเร็จทั้งชุดหรือไม่สำเร็จเลย)
 *   อ่านค่าหลังล็อกแถว และคำนวณต่อเนื่องภายใน transaction เดียวกัน
 *   แถวซ้ำในชุดเดียวกันต้องเทียบกับค่าที่แถวก่อนหน้าเพิ่งตั้ง
 * • ads.subContext — อ่านตรงด้วย SQL
 * • ads.list      — งานสรุปสถิติ ใช้ snapshot แล้วรันอัลกอริทึมเดิมเป๊ะ (สูตร CPM/CPE ห้ามเพี้ยน)
 */
const { query, withTransaction, updateRow, asJson } = require('./_base');
const { loadSnapshot } = require('./_snapshot');
const logic = require('../logic');
const { shouldApplyOrganicMetrics, shouldApplyCumulativeMetric } = require('../metricSync');
const {
    now, clone, scopeProjects,
    resolveGroupTarget, resolveGroupProducts, resolveGroupCtype, resolveGroupMedia, resolveGroupCampaign,
    engagementOf, clipCostMetrics, perfVerdict,
    maybeStamp, stampWaitReason, normalizeStamp, stampAtFor, pfmManagedSpend, postCheckWaiting,
    adRanBySpend, effectiveAdStatus, postNoGencode, pooledCpe, viewsMissingReason, firstByIdPost,
    adStatusAuto, pfmSourceBrands, isPfmBrand, gencodeDays, gencodeDayLeft, effectiveCart,
    adStatusLocked, adsTabOf
} = logic;

// ===== สแตมป์ Performance ตอนค่าแอดถึงเกณฑ์ =====
// ค่าแอดสะสมถึง AD_STAMP_AT (ประกาศใน logic.js) เมื่อไหร่ ให้เก็บภาพนิ่งของผลงาน ณ ตอนนั้นไว้ถาวร
// เดิมไฟล์นี้มีตัวห่อ maybeStamp + สำเนาตรรกะไว้กันบั๊ก "logic.js ไม่ได้ประกาศ AD_STAMP_AT"
// ตอนนี้ logic.js ประกาศแล้ว สำเนานั้นจึงไม่เคยถูกเรียกอีก (โค้ดตาย) และไม่มีเงื่อนไข "รอค่าตัว"
// จึงตัดทิ้ง ให้ adsSync ใช้กฎชุดเดียวกับ submissions.updateOne เป๊ะ

// ============================ ads (ติดตามการยิงแอด + สรุปค่าแอด) ============================
// รับข้อมูลจากระบบยิงแอดของบริษัท — จับคู่ด้วย Gencode หรือ ID Post
// ค่าแอดไม่ถูกแสดงที่ไหนในหน้าเว็บ ใช้เป็นตัวจุดชนวนสแตมป์อย่างเดียว
const { METRIC_KEYS, recordApi } = require('../performanceSources');

const lowerTrim = v => String(v == null ? '' : v).trim().toLowerCase();

const adsSync = {
    // ID Post ที่จะส่งไปถาม PFM — เฉพาะ TikTok ของแบรนด์ที่ PFM ตัวนั้นดูแล (ผู้ใช้สั่ง 6 ต.ค. 2026)
    // เดิมถามทุกแบรนด์ (Jula's Herb ก็ถูกส่งไปถาม PFM ของ Beauterry) · brands = แบรนด์ของ PFM ตัวนั้น (logic.js pfmSourceBrands)
    // ต้องตรงกับ logic.js viewsMissingReason
    async itemIds(brands = pfmSourceBrands('beauterry-pfm')) {
        const keys = [...new Set((brands || []).map(lowerTrim).filter(Boolean))];
        if (!keys.length) return [];
        const result = await query(
            `SELECT DISTINCT btrim(s.id_post) AS id_post
             FROM submissions s
             JOIN projects p ON p.id = s.project_id
             WHERE s.platform ILIKE 'tiktok%'
               AND nullif(btrim(s.id_post), '') IS NOT NULL
               AND lower(btrim(p.brand)) = ANY($1::text[])
             ORDER BY id_post`,
            [keys]
        );
        return result.rows.map(row => String(row.id_post));
    },

    async apply(rows, { brands: onlyBrands = null } = {}) {
        // stale = แถวที่เวลาอัปเดตของต้นทางไม่ใหม่กว่าเดิม · stale_raised = ในนั้นมีกี่แถวที่ยังรับยอดที่สูงขึ้นได้
        // other_brand = แถวจาก PFM ที่ตรงกับคลิปของแบรนด์อื่น (ไม่ใช่แบรนด์ของ PFM ตัวนั้น) — ไม่รับ (6 ต.ค. 2026)
        // onlyBrands = ชุดนี้มาจากคำขอของแบรนด์ไหน (ซิงก์ PFM หลายแบรนด์ถามทีละแบรนด์ · 9 ต.ค. 2026) — แถวที่มี pfm_source
        // จับคู่ได้เฉพาะคลิปของแบรนด์นั้น (และต้องเป็นแบรนด์ของ source นั้นด้วย) · ไม่ส่ง = ทุกแบรนด์ของ source เหมือนเดิม
        const out = { updated: 0, stale: 0, stale_raised: 0, regressed_metrics: 0,
            stamped: 0, not_found: [], skipped: 0, other_brand: 0 };
        if (!rows || !rows.length) return out;

        return withTransaction(async client => {
            // Lock rows in id order before reading values; manual edits use the same lock.
            // Re-read project identity inside this transaction, never apply a pre-lock snapshot.
            const locked = await client.query(`SELECT s.*, p.brand AS sync_brand, p.campaign_type AS sync_campaign_type
                FROM submissions s JOIN projects p ON p.id = s.project_id
                WHERE s.id = ANY($1::int[]) OR btrim(s.id_post) = ANY($2::text[]) OR btrim(s.gencode) = ANY($3::text[])
                ORDER BY s.id FOR UPDATE OF s`, [
                rows.map(r => Number(r.submission_id)).filter(id => Number.isSafeInteger(id) && id > 0 && id <= 2147483647),
                rows.map(r => String(r.id_post || '').trim()).filter(Boolean),
                rows.map(r => String(r.gencode || '').trim()).filter(Boolean)
            ]);
            const snap = { submissions: locked.rows };
            const brandOf = Object.fromEntries(locked.rows.map(s => [s.project_id, s.sync_brand]));
            const typeOf = Object.fromEntries(locked.rows.map(s => [s.project_id, s.sync_campaign_type]));
            const onlyKeys = Array.isArray(onlyBrands) ? new Set(onlyBrands.map(lowerTrim)) : null;
            const poolFor = source => {
                const brands = source ? pfmSourceBrands(source) : null;
                if (!brands) return snap.submissions;
                const keys = new Set(brands.map(lowerTrim).filter(k => !onlyKeys || onlyKeys.has(k)));
                return snap.submissions.filter(s => keys.has(lowerTrim(brandOf[s.project_id])));
            };
            const matches = r => x =>
                (r.submission_id && x.id === Number(r.submission_id))
                || (r.gencode && String(x.gencode || '').trim() === String(r.gencode).trim())
                || (r.id_post && String(x.id_post || '').trim() === String(r.id_post).trim());
            // เก็บ "คอลัมน์ที่ถูกแตะ" ต่อ submission เพื่อไม่เขียนทับฟิลด์ที่ไม่เกี่ยวข้อง
            const touched = new Map();   // subId -> { sub, cols:Set }
            const mark = (s, col) => {
                let e = touched.get(s.id);
                if (!e) { e = { sub: s, cols: new Set() }; touched.set(s.id, e); }
                e.cols.add(col);
            };

            for (const r of rows) {
                const key = String(r.gencode || r.id_post || r.submission_id || '').trim();
                if (!key) { out.skipped++; continue; }
                const s = poolFor(r.pfm_source).find(matches(r));
                if (!s) {
                    // มีคลิปที่ตรง แต่เป็นของแบรนด์อื่น = ไม่ใช่งานของ PFM ตัวนี้ — ไม่เขียนอะไรลงไป
                    if (r.pfm_source && snap.submissions.some(matches(r))) out.other_brand++;
                    else out.not_found.push(key);
                    continue;
                }
                // ค่าแอดเดินหน้าอย่างเดียว กันข้อมูลย้อนหลังมาลบยอดสะสม
                if (r.ad_spend !== undefined) {
                    const next = Number(r.ad_spend) || 0;
                    if (next > (Number(s.ad_spend) || 0)) { s.ad_spend = next; mark(s, 'ad_spend'); }
                }
                if (r.ad_reach !== undefined && r.ad_reach !== null && r.ad_reach !== '') {
                    const next = Number(r.ad_reach);
                    if (Number.isFinite(next) && next >= 0
                        && (!r.pfm_source || next > (Number(s.ad_reach) || 0))) {
                        s.ad_reach = next;
                        mark(s, 'ad_reach');
                    }
                }
                // วันยิงแอด (ad_end) — PFM บอกวันแรกที่มีค่าแอดจริงมาให้ ลงให้เฉพาะแถวที่ยังว่าง
                // ไม่ทับวันที่ที่มีอยู่แล้ว (คนอาจตั้งใจแก้เอง)
                if (r.first_ad_date && !s.ad_end) { s.ad_end = r.first_ad_date; mark(s, 'ad_end'); }
                // Beauterry มี ad เกาะคลิปแล้ว = ยิงแล้ว ไม่ต้องรอค่าแอด (ad ที่เพิ่งยิงยังไม่มี spend)
                // ตั้งทางเดียว ไม่ย้อนกลับเป็น "ยังไม่ยิง" ให้คนกดเองถ้าจะยกเลิก
                if (r.ad_launched === true && s.ad_status !== 'ยิงแล้ว') { s.ad_status = 'ยิงแล้ว'; mark(s, 'ad_status'); }
                if (r.pfm_source) {
                    s.perf_sources = recordApi(s.perf_sources, r, now());
                    mark(s, 'perf_sources');
                }
                const manual = s.perf_sources?.mode === 'manual';
                const unavailable = ['snapshot_only', 'source_unavailable', 'pending', 'source_not_found'].includes(r.organic_metrics_status);
                const hasOrganicMetrics = !manual && !unavailable && METRIC_KEYS.some(k => r[k] !== undefined);
                // แหล่งข้อมูลเดิมที่ยังไม่ส่ง source timestamp ต้องทำงานเหมือนเดิม
                // ส่วน PFM adapter ต้องผ่าน freshness guard ก่อนเขียน organic metrics
                const fresh = !hasOrganicMetrics || !r.pfm_source
                    || shouldApplyOrganicMetrics(r.source_updated_at, s.perf_synced_at);
                // 2 ต.ค. 2026: เวลาอัปเดตของต้นทางไม่ขยับ (หรือไม่ส่งมา) แต่ยอดสูงขึ้นจริง → รับเฉพาะช่องที่สูงขึ้น
                // ยอดวิว/engagement เป็นยอดสะสมขึ้นอย่างเดียว ค่าที่สูงกว่าจึงใหม่กว่าแน่นอน (ของเดิมทิ้งทั้งชุด ยอดเลยค้างที่ค่าแรก)
                // perf_synced_at ไม่ขยับในกรณีนี้ — ยังเป็นเวลาของต้นทางรอบล่าสุดที่ใหม่จริง
                let raised = false;
                for (const k of METRIC_KEYS) {
                    if (!hasOrganicMetrics || r[k] === undefined) continue;
                    const next = Number(r[k]) || 0;
                    if (!shouldApplyCumulativeMetric(next, s[k], Boolean(r.pfm_source))) {
                        out.regressed_metrics++;
                        continue;
                    }
                    if (!fresh && !(next > (Number(s[k]) || 0))) continue;
                    s[k] = next;
                    mark(s, k);
                    if (!fresh) raised = true;
                }
                if (fresh) {
                    if (hasOrganicMetrics && r.source_updated_at) {
                        s.perf_synced_at = new Date(r.source_updated_at).toISOString();
                        mark(s, 'perf_synced_at');
                    }
                } else {
                    out.stale++;
                    if (raised) out.stale_raised++;
                }
                s.ad_synced_at = now();
                s.updated_at = now();
                mark(s, 'ad_synced_at');
                mark(s, 'updated_at');
                out.updated++;
                if (maybeStamp(s, stampAtFor(brandOf[s.project_id]), typeOf[s.project_id])) { out.stamped++; mark(s, 'perf_stamp'); }
            }

            // persist() ของเดิม = เขียนไฟล์ทั้งก้อน · ที่นี่ = UPDATE จริงใน transaction เดียว
            if (touched.size) {
                for (const { sub, cols } of touched.values()) {
                    const patch = {};
                    for (const c of cols) {
                        patch[c] = ['perf_stamp', 'perf_sources'].includes(c) ? asJson(sub[c]) : sub[c];
                    }
                    await updateRow('submissions', sub.id, patch, client);
                }
            }
            return out;
        });
    }
};

const adCpm = (spend, reach) => (reach > 0 ? Math.round(spend / (reach / 1000)) : 0);

const ads = {
    // หา project ของ submission (สำหรับตรวจสิทธิ์ทีม + logging)
    async subContext(subId) {
        const id = Number(subId);
        if (!Number.isFinite(id)) return null;   // ของเดิม .find() ไม่เจอ → null
        const s = (await query('SELECT * FROM submissions WHERE id = $1', [id])).rows[0];
        if (!s) return null;
        const p = (await query('SELECT * FROM projects WHERE id = $1', [s.project_id])).rows[0] || null;
        // ตะกร้าของคลิปนี้ (รายคนก่อน → ชุด Content Type ของกลุ่ม) — คลิปติดตะกร้า (แท็บ C-ADS) กดสถานะยิงแล้วเองได้ (routes/ads.js · 2 ธ.ค. 2026)
        const grp = (p && Array.isArray(p.ad_groups)) ? p.ad_groups.find(g => g && g.key === s.group_key) : null;
        const cart = effectiveCart(s, grp, s.content_type || resolveGroupCtype(grp, s.platform));
        return { submission: clone(s), project_id: s.project_id, team_id: p ? p.team_id : null, brand: p ? p.brand : null, project_name: p ? p.name : null, account_name: s.account_name, cart };
    },

    // รายการโพสต์ที่ "มีลิงก์โพสต์แล้ว" + ข้อมูลแอด พร้อมสรุปภาพรวม
    // filters: { scopeBrands, brand, status, from, to }
    async list({ scopeBrands = null, brand, status, from, to } = {}) {
        const snap = await loadSnapshot(['projects', 'submissions', 'teams']);

        const projById = {};
        snap.projects.forEach(p => { projById[p.id] = p; });

        // ค่าตัวของแต่ละแถว ไว้คิด CPE รวมของการ์ดบนหน้า (ค่าตัว ÷ engagement — pooledCpe) · แถวส่งค่าตัวเป็น fee แล้ว (คอลัมน์ BUDGET 2 พ.ย. 2026 — ค่าตัวไม่ใช่ข้อมูลลับ ที่ปิดคือค่าแอด)
        const costIn = new Map();
        // ID Post ซ้ำ: ซิงก์ลงยอดแถว id ต่ำสุด — คิดจากแถวของแบรนด์ที่ต่อ PFM เท่านั้น แบบเดียวกับ adsSync.apply (แบรนด์อื่นไม่ถูกซิงก์ · 6 ต.ค. 2026) · ไม่กรองสิทธิ์/สถานะ
        const pfmProjIds = new Set(snap.projects.filter(p => isPfmBrand(p.brand)).map(p => p.id));
        const firstByPost = firstByIdPost(snap.submissions.filter(s => pfmProjIds.has(s.project_id)));
        const today = new Date();   // คอลัมน์ DAY LEFT — วันนี้ตัวเดียวทั้งรายการ (แบบ pg/kols.js)
        let rows = snap.submissions
            // เฉพาะโพสต์ที่มีลิงก์แล้ว และเฉพาะแคมเปญ KOL — งานจ้างอื่น ๆ ไม่เข้าหน้ายิงแอด
            .filter(s => s.post_url && String(s.post_url).trim()
                && ((projById[s.project_id] || {}).campaign_type || 'kol') !== 'other')
            .map(s => {
                const p = projById[s.project_id];
                const team = p ? snap.teams.find(t => t.id === p.team_id) : null;
                const spend = Number(s.ad_spend) || 0;
                const reach = Number(s.ad_reach) || 0;
                // ค่าแอดถึงเกณฑ์แล้วแต่ยังสแตมป์ไม่ได้เพราะรออะไร: 'views' ยอดวิว / 'fee' ค่าตัว (ไม่ได้รอ = null)
                // KOL รายคนไม่รอค่าตัว (0 = ได้ฟรี) — ประเภทแคมเปญส่งต่อให้ทั้งเหตุที่รอและการคิดต้นทุน
                const stampAt = stampAtFor(p && p.brand);
                const campaignType = p ? p.campaign_type : undefined;
                const waitReason = stampWaitReason(s, stampAt, campaignType);
                // กลุ่มโฆษณาที่ KOL คนนี้สังกัด (ผูก Target/Content Type จาก Project อัตโนมัติ)
                const grp = (p && Array.isArray(p.ad_groups)) ? p.ad_groups.find(g => g.key === s.group_key) : null;
                // Content Type ผูกกับคน (1 Platform ในกลุ่มเดียวมีได้หลายอย่าง) แถวเก่าค่อยถอยไปใช้ของกลุ่ม
                const ct = s.content_type || resolveGroupCtype(grp, s.platform);
                const media = resolveGroupMedia(grp, s.platform, ct);
                // DAY LEFT (ผู้ใช้สั่ง 10 พ.ย. 2026) — วัน Gencode ที่เหลือ สูตรเดียวกับหน้า KOL Analytics (logic.js gencodeDayLeft)
                // กลุ่ม "-" ที่แถวนี้ยังไม่มี Gencode = 0 วัน → day_left null (หน้าเว็บขึ้น "ไม่ใช้" ตาม no_gencode)
                const noGencode = postNoGencode(s, grp);
                const codeDays = gencodeDays(s, noGencode);
                const cart = effectiveCart(s, grp, ct);
                costIn.set(s.id, { fee: s.budget, adSpend: spend, engagement: engagementOf(s), campaignType, feeFree: s.fee_free });
                return {
                    sub_id: s.id,
                    account_name: s.account_name,
                    platform: s.platform || null,
                    product: s.product || (resolveGroupProducts(grp, s.platform).join(', ') || null),
                    // Target ตามสินค้าของคลิปนี้ (แคมเปญที่ตั้ง Target ต่อสินค้า) — ไม่รู้สินค้าใช้ Target รวมของ Platform
                    target: resolveGroupTarget(grp, s.platform, s.product),
                    campaign: resolveGroupCampaign(grp, s.platform, ct),   // คอลัมน์ CAMPAIGN (ตั้งต่อชุด Content Type)
                    // ติดตะกร้า (TikTok · 11 พ.ย. 2026) — ตั้งต่อชุด Content Type · true / false / null (แคมเปญก่อนมีช่องนี้ / ไม่ใช่ TikTok)
                    // ตั้งรายคนได้ (16 พ.ย. 2026 · submissions.cart) — มีค่ารายคน = ใช้ค่านั้นก่อนกลุ่ม
                    // ติดตะกร้า = แท็บ C-ADS ของหน้า Ads (2 ธ.ค. 2026 · logic.adsTabOf)
                    cart,
                    content_type: ct,
                    media_type: media.media_type,
                    group_format: media.content_format,
                    gencode: s.gencode || null,
                    // กลุ่ม "-" (ไม่ใช้ Gencode) และแถวนี้ยังไม่มีค่า → หน้าเว็บขึ้น "ไม่ใช้" แทนช่องว่าง (แยกจาก "ยังไม่กรอก")
                    no_gencode: noGencode,
                    id_post: s.id_post || null,
                    post_url: s.post_url,
                    post_date: s.post_date || null,
                    // อายุ Gencode (วัน) + วันที่เหลือ — ไม่มีวันลงโพสต์ / ไม่ใช้ Gencode = day_left null
                    gencode_days: codeDays,
                    day_left: gencodeDayLeft(s.post_date, codeDays, today),
                    // ใครแก้ล่าสุดเมื่อไหร่ (ว่าง = ข้อมูลเก่าก่อนมีฟีเจอร์นี้)
                    post_url_at: s.post_url_at || null, post_url_by: s.post_url_by || null,
                    gencode_at: s.gencode_at || null, gencode_by: s.gencode_by || null,
                    id_post_at: s.id_post_at || null, id_post_by: s.id_post_by || null,
                    post_date_at: s.post_date_at || null, post_date_by: s.post_date_by || null,
                    post_check: s.post_check || null,
                    // เวลาที่ทีมอนุมัติข้อมูลโพสต์ — หน้าเว็บใช้คิด "วันพร้อมยิง" ของคอลัมน์ระยะเวลายิง (client/src/data/adTiming.js)
                    post_check_at: s.post_check_at || null,
                    project_id: s.project_id,
                    project_name: p ? p.name : null,
                    brand: p ? (p.brand || 'อื่นๆ') : 'อื่นๆ',
                    // เกณฑ์ค่าแอดที่จะสแตมป์ของแบรนด์นี้ — หน้าเว็บใช้ถามยืนยันและบอกตัวเลขในคำอธิบาย
                    stamp_at: stampAt,
                    team_id: p ? p.team_id : null,
                    team_name: team ? team.name : null,
                    ad_status: s.ad_status || 'ยังไม่ยิง',
                    // สถานะที่เอาไว้โชว์และนับ — รวมแถวที่ยังไม่มีใครกดแต่ค่าแอดเดินแล้ว
                    // ad_status ด้านบนยังเป็นค่าที่คนกดจริง (ใช้กับ guard และฟีด content export)
                    ad_status_shown: effectiveAdStatus(s),
                    // true = รู้ว่ายิงแล้วเพราะมีค่าแอด ไม่ใช่เพราะมีคนกดยืนยัน
                    ad_done_from_spend: adRanBySpend(s) && s.ad_status !== 'ยิงแล้ว',
                    // Preserve evidence visibility when the amount itself is masked for members.
                    ad_has_spend: adRanBySpend(s),
                    ad_spend: spend,
                    ad_reach: reach,
                    // คอลัมน์ BUDGET = ค่าตัว KOL ของคลิปนี้ (ผู้ใช้สั่ง 2 พ.ย. 2026) — ไม่ปิดตามสิทธิ์ เหมือนหน้า KOL Analytics (ที่ปิดคือค่าแอด / CPM)
                    // ยังไม่ใส่ / ได้ฟรี ดูที่ fee_missing / fee_free ด้านล่าง
                    fee: Number(s.budget) || 0,
                    // ค่าแอดมาจาก PFM อัตโนมัติ (หน้าโฆษณาไม่ให้กรอกทับ) — TikTok ของแบรนด์ที่ยังไม่ต่อ PFM กรอกเองได้
                    spend_from_pfm: pfmManagedSpend(s, p && p.brand),
                    // สถานะยิงแล้วมาจาก PFM (ปุ่มสถานะเป็นป้ายอ่านอย่างเดียว) — TikTok ของแบรนด์ที่ต่อ PFM แล้วเท่านั้น (6 ต.ค. 2026)
                    status_auto: adStatusAuto(s, p && p.brand),
                    // ปุ่มสถานะกดเองไม่ได้ = status_auto ที่ไม่ได้ติดตะกร้า — คลิปติดตะกร้า (C-ADS) ทีมกดยิงแล้วเองได้ (2 ธ.ค. 2026 · logic.adStatusLocked)
                    status_locked: adStatusLocked(s, p && p.brand, cart),
                    ad_start: s.ad_start || null,
                    ad_end: s.ad_end || null,
                    ad_note: s.ad_note || null,
                    // KOL PFM ของ WeBoostX (IG / FB · 19 ต.ค. 2026) — engagement จากแอดต่อ 1,000 impressions จัดอันดับในแบรนด์ + แพลตฟอร์ม
                    // ไม่ใช่ CPM/CPE ของเรา · ?? null = ฐานที่ยังไม่มีคอลัมน์ก็ไม่พัง
                    weboostx_pfm: s.weboostx_pfm == null ? null : Number(s.weboostx_pfm),
                    weboostx_pfm_grade: s.weboostx_pfm_grade ?? null,
                    // ชื่อไฟล์สำเนารูปปก — routes/ads.js ใช้ทำ path รูป (?v=) แล้วลบทิ้งก่อนส่งให้เบราว์เซอร์
                    thumbnail_local: s.thumbnail_local ?? null,
                    cpm: adCpm(spend, reach),
                    // ทำไมยังไม่มียอดวิว (ป้าย Not rated / Awaiting data) — null = มียอดวิวแล้ว (logic.js viewsMissingReason)
                    views_reason: viewsMissingReason(s, firstByPost, p && p.brand),
                    perf_sources: s.perf_sources || null,
                    perf_synced_at: s.perf_synced_at || null,
                    // Individual fields let the existing performance editor open
                    // without resetting engagement components to zero.
                    ...Object.fromEntries(METRIC_KEYS.filter(k => k !== 'views').map(k => [k, Number(s[k]) || 0])),
                    // Performance ของคอนเทนต์ — ใช้ตัดสินว่าควรยิงต่อหรือหยุด
                    ...(() => {
                        const views = Number(s.views) || 0;
                        const eng = engagementOf(s);
                        // ยังไม่ใส่ค่าตัว = content_cpm/cpe เป็น null และยังไม่ตัดสิน (กฎเดียวกับหน้า Report — ดู clipCostMetrics)
                        const { fee_missing, fee_free, cpm: cCpm, cpe: cCpe } = clipCostMetrics({ fee: s.budget, adSpend: spend, views, engagement: eng, campaignType, feeFree: s.fee_free });
                        return {
                            views, engagement: eng, fee_missing, fee_free: fee_free === true,
                            content_cpm: cCpm, content_cpe: cCpe,
                            performance: views > 0 ? perfVerdict({ fee_missing, views, cpm: cCpm, cpe: cCpe }) : null,
                            perf_stamp: s.perf_stamp ? normalizeStamp(clone(s.perf_stamp)) : null,
                            stamp_waiting: waitReason !== null,
                            stamp_wait_reason: waitReason
                        };
                    })(),
                    // Performance ของคอนเทนต์ — ใช้ตัดสินว่าควรยิงต่อหรือหยุด
                    // (ของเดิมเขียนบล็อกนี้ซ้ำสองรอบ ค่าที่ได้เหมือนกันทุกคีย์ — คงไว้เพื่อความเหมือนเป๊ะ)
                    ...(() => {
                        const views = Number(s.views) || 0;
                        const eng = engagementOf(s);
                        // ยังไม่ใส่ค่าตัว = content_cpm/cpe เป็น null และยังไม่ตัดสิน (กฎเดียวกับหน้า Report — ดู clipCostMetrics)
                        const { fee_missing, fee_free, cpm: cCpm, cpe: cCpe } = clipCostMetrics({ fee: s.budget, adSpend: spend, views, engagement: eng, campaignType, feeFree: s.fee_free });
                        return {
                            views, engagement: eng, fee_missing, fee_free: fee_free === true,
                            content_cpm: cCpm, content_cpe: cCpe,
                            performance: views > 0 ? perfVerdict({ fee_missing, views, cpm: cCpm, cpe: cCpe }) : null,
                            perf_stamp: s.perf_stamp ? normalizeStamp(clone(s.perf_stamp)) : null,
                            stamp_waiting: waitReason !== null,
                            stamp_wait_reason: waitReason
                        };
                    })()
                };
            });

        rows = scopeProjects(rows, scopeBrands);
        if (brand) rows = rows.filter(r => r.brand === brand);
        // โพสต์ที่เอเจนซี่ส่งมาแต่ทีมยังไม่ตรวจ ยังไม่ขึ้นหน้านี้ — นับไว้บอกบนหน้า Ads ว่ามีรออยู่ที่แคมเปญไหน
        const checkWaiting = rows.filter(postCheckWaiting);
        rows = rows.filter(r => !postCheckWaiting(r));
        // กรองตามสถานะที่โชว์ — ถามหา "ยังไม่ยิง" ต้องไม่ได้แถวที่ค่าแอดเดินแล้วติดมาด้วย
        if (status) rows = rows.filter(r => r.ad_status_shown === status);
        if (from) rows = rows.filter(r => !r.post_date || r.post_date >= from);
        if (to) rows = rows.filter(r => !r.post_date || r.post_date <= to);

        rows.sort((a, b) => (b.post_date || '').localeCompare(a.post_date || ''));

        // สรุปภาพรวม — แถวทั้งหมดยังส่งไปใน rows (หน้าเว็บแยกแท็บเอง)
        //  summary      = ความหมายเดิม (ทุกคลิปยกเว้นกลุ่มที่ไม่ใช้ Gencode · 5 ต.ค. 2026) + ป้ายรอทีมตรวจ — คงไว้ให้หน้าเว็บรุ่นก่อน (แท็บที่เปิดค้างตอน deploy)
        //                 แยกแท็บด้วย no_gencode อย่างเดียว การ์ดจะตรงกับตารางของมัน
        //  summary_ads  = แท็บ "ต้องยิงแอด" ของหน้าเว็บรุ่นใหม่ (ไม่รวมคลิปติดตะกร้า · logic.adsTabOf) · summary_cads = แท็บ "C-ADS" (2 ธ.ค. 2026)
        const summarize = list => {
            const totalSpend = list.reduce((s, r) => s + r.ad_spend, 0);
            const totalReach = list.reduce((s, r) => s + r.ad_reach, 0);
            // นับตามสถานะที่โชว์ ไม่งั้นการ์ด "ยิงแอดแล้ว" ขึ้น 0 ทั้งที่หลายแถวมีค่าแอดเดินแล้ว
            const doneCount = list.filter(r => r.ad_status_shown === 'ยิงแล้ว').length;
            // CPE รวม (การ์ดบนหน้า) = ค่าตัว ÷ engagement ของโพสต์ในแท็บ (ไม่รวมค่าแอด · 5 ต.ค. 2026) — คิดเฉพาะโพสต์ที่ใส่ค่าตัวแล้วและมี engagement
            const pooled = pooledCpe(list.map(r => costIn.get(r.sub_id)));
            // สรุปตามแบรนด์
            const bm = {};
            list.forEach(r => {
                if (!bm[r.brand]) bm[r.brand] = { brand: r.brand, spend: 0, reach: 0, posts: 0 };
                bm[r.brand].spend += r.ad_spend;
                bm[r.brand].reach += r.ad_reach;
                bm[r.brand].posts += 1;
            });
            const byBrand = Object.values(bm)
                .map(b => ({ ...b, cpm: adCpm(b.spend, b.reach) }))
                .sort((a, b) => b.spend - a.spend);
            return {
                total_posts: list.length,
                done_count: doneCount,
                pending_count: list.length - doneCount,
                total_spend: totalSpend,
                total_reach: totalReach,
                cpm: adCpm(totalSpend, totalReach),
                cpe: pooled.cpe,                                        // null = ยังไม่มีโพสต์ให้คิด · member ถูกซ่อนที่ routes/ads.js
                cpe_clips: pooled.clips,                                // จำนวนโพสต์ที่ใช้คิด CPE
                eng_posts: list.filter(r => r.engagement > 0).length,   // โพสต์ที่มี engagement แล้ว (รวมที่ยังไม่ใส่ค่าตัว)
                by_brand: byBrand
            };
        };
        const legacyRows = rows.filter(r => r.no_gencode !== true);
        const cadsRows = rows.filter(r => adsTabOf(r) === 'cads');

        return {
            summary: {
                ...summarize(legacyRows),                               // ความหมายเดิม: ไม่รวมคลิปในกลุ่มที่ไม่ใช้ Gencode (หน้าเว็บรุ่นก่อน)
                no_gencode_posts: rows.length - legacyRows.length,      // คลิปในกลุ่มที่ไม่ใช้ Gencode (ความหมายเดิม)
                cads_posts: cadsRows.length,                            // คลิปในแท็บ "C-ADS" (ติดตะกร้า)
                check_waiting: checkWaiting.length,
                check_pending: checkWaiting.filter(r => r.post_check === 'pending').length,     // รอทีมตรวจ
                check_returned: checkWaiting.filter(r => r.post_check === 'returned').length,   // รอเอเจนซี่แก้
                check_waiting_projects: Object.values(checkWaiting.reduce((m, r) => {
                    m[r.project_id] = m[r.project_id] || { project_id: r.project_id, project_name: r.project_name, count: 0, pending: 0, returned: 0 };
                    m[r.project_id].count += 1;
                    m[r.project_id][r.post_check === 'returned' ? 'returned' : 'pending'] += 1;
                    return m;
                }, {}))
            },
            // การ์ดของแท็บต้องยิงแอด / C-ADS (หน้าเว็บรุ่นใหม่) — routes/ads.js maskCost ปิดต้นทุนให้ member แบบเดียวกับ summary
            summary_ads: summarize(rows.filter(r => adsTabOf(r) === 'ads')),
            summary_cads: summarize(cadsRows),
            rows
        };
    }
};

module.exports = { ads, adsSync };
