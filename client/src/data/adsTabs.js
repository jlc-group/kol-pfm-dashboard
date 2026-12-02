// แท็บของหน้า Ads (ผู้ใช้สั่ง 5 ต.ค. 2026 + C-ADS 2 ธ.ค. 2026) — เรียงตามที่แสดง: ต้องยิงแอด | ไม่ต้องยิงแอด | C-ADS (สุดท้าย · ผู้ใช้สั่ง)
//   ads   = ต้องยิงแอด
//   cads  = C-ADS — คลิปติดตะกร้า (row.cart === true · รายคนก่อน ไม่ตั้ง = ตามชุด Content Type) ทีมยิงเองแล้วกดสถานะยิงแล้วเองได้
//           มาก่อนแท็บไม่ต้องยิง (ผู้ใช้สั่ง "คลิปไหนติดตะกร้าให้มาอยู่แท็บ C-ADS")
//   noads = ไม่ต้องยิงแอด / ไม่ใช้ Gencode (row.no_gencode — กลุ่มไม่ใช้ Gencode และคลิปยังไม่มี Gencode)
// ต้องตรงกับ adsTabOf ฝั่ง server (server/src/store/logic.js) — การ์ดสรุปของแต่ละแท็บ server นับด้วยกติกาเดียวกัน
export const ADS_TABS = ['ads', 'noads', 'cads'];
export const ADS_TAB_LABEL = { ads: 'ต้องยิงแอด', cads: 'C-ADS', noads: 'ไม่ต้องยิงแอด' };

export function adsTabOf(row) {
    if (row && row.cart === true) return 'cads';
    if (row && row.no_gencode === true) return 'noads';
    return 'ads';
}

// แท็บที่จำไว้ในเครื่อง (localStorage) — ค่าอื่น / อ่านไม่ได้ = แท็บต้องยิงแอด
export const cleanAdsTab = v => (ADS_TABS.includes(v) ? v : 'ads');
