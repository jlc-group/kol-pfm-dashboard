# KOL Content Export for Beauterry PFM

This read-only endpoint is a separate integration from the hourly metrics
sync. It exposes one brand's TikTok submissions that already have an
`id_post` and are still marked `ยังไม่ยิง`. There is one feed per brand served
by Beauterry PFM (since 2026-10-09, beauterry-pfm `docs/kol-content-sync.md`
"Multiple brands").

## Endpoint

```text
GET /api/integrations/<brand>/content-candidates
X-KOL-Content-Key: <KOL_CONTENT_EXPORT_KEY>
```

| brand | `<brand>` | brand filter |
|---|---|---|
| Beauterry | `beauterry` | `KOL_CONTENT_EXPORT_BRAND` (default `Beauterry`, unchanged) |
| Jarvit | `jarvit` | `Jarvit` |
| Jernis | `jernis` | `Jernis` |

Codes come from `server/src/store/logic.js` `PFM_BRAND_CODES`. An unknown code
returns `404 UNKNOWN_BRAND` (checked after the key) and never falls back to
Beauterry. All brands use the same key.

Optional query parameters:

- `limit`: 1-500, default 100
- `updated_since`: ISO datetime; returns rows changed after this timestamp

The server always applies these filters and does not let the caller choose a
different brand:

- `projects.brand` = the brand of the requested feed (Beauterry: `KOL_CONTENT_EXPORT_BRAND`)
- `platform ILIKE 'tiktok%'`
- `ad_status = 'ยังไม่ยิง'`
- not a clip whose campaign group is set to "no Gencode" (`ad_groups[].no_gencode = true`) while the clip still has no Gencode — those clips need no ads and sit in the Ads page tab "ไม่ต้องยิงแอด / ไม่ใช้ Gencode" (5 Oct 2026)
- not a clip with the TikTok shopping cart (ติดตะกร้า) — the team runs those ads itself from the Ads page tab "C-ADS" (2 Dec 2026). Cart = the clip's own setting (`submissions.cart`) first, otherwise the campaign group's Content Type set (`logic.effectiveCart`, same rule as the Ads page). This filter runs in the server code, so `limit` is applied after it: a page is never emptied by cart clips
- numeric, non-empty `id_post`

## Response

```json
{
  "status": "success",
  "data": {
    "count": 1,
    "has_more": false,
    "filters": {
      "brand": "Beauterry",
      "platform": "TikTok",
      "ad_status": "ยังไม่ยิง"
    },
    "items": [
      {
        "submission_id": 123,
        "id_post": "7412345678901234567",
        "gencode": "#example",
        "brand": "Beauterry",
        "platform": "TikTok",
        "status": "confirmed",
        "ad_status": "ยังไม่ยิง",
        "post_check": "ok",
        "post_url": "https://www.tiktok.com/@creator/video/7412345678901234567",
        "post_date": "2026-09-20",
        "updated_at": "2026-09-20T10:00:00.000Z"
      }
    ]
  }
}
```

This endpoint is read-only and never changes KOL submissions. It is disabled
unless `KOL_CONTENT_EXPORT_ENABLED=true` and a separate
`KOL_CONTENT_EXPORT_KEY` are configured. Do not reuse `ADS_SYNC_KEY` or
`BEAUTERRY_PFM_EXPORT_KEY`.

The Beauterry consumer may import a row only after TikTok has authorized that
video under the configured Beauterry advertiser. `id_post` and `gencode` do
not replace TikTok's one-time `auth_code`.
