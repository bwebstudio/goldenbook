// One-off data fix, 8 Dec 2026 (complaints from GoldenBook about Lisboa,
// Madeira and the Arribas hotel). Dry run by default; --confirm writes.
// Every row it touches is saved first to docs/data-fixes/.
//
//   1. Hours "open 24 hours" stored as Sunday 00:00-23:59 + six closed days.
//      Google encodes 24h as ONE period starting on Sunday; the March import
//      stored it as such, so the app shows these places closed Monday to
//      Saturday (ARRIBAS SINTRA HOTEL, 7 places). -> hotels: 00:00-23:59 every
//      day; the other two (a restaurant, a safari) are cleared as in 2.
//
//   2. Weeks where every stored day is closed. All 23 come from the Firestore
//      migration of 12 Mar 2026 (no editor ever wrote them) and the app shows
//      the place as closed all week. -> rows removed: "hours unknown", which
//      the app shows as no hours and NOW does not filter. The team fills the
//      real hours in the editor.
//
//   3. COMPANHIA PORTUGUEZA DO CHÁ (Porto) was created from the Google listing
//      of the LISBON shop and then re-addressed by hand: it kept the Lisbon
//      google_place_id, coordinates and rating, so its map pin sits in Lisbon
//      and the Lisbon shop could not be added ("already exists"). -> the Porto
//      shop's own Google listing; rating cleared (it was Lisbon's).
//
// Usage: npx tsx src/scripts/fix-2026-12-hours-and-cha.ts [--confirm]

import 'dotenv/config'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { db } from '../db/postgres'

const CONFIRM = process.argv.includes('--confirm')

const CHA_PORTO_ID = '8bd1db09-3d0d-437e-a30e-3bc640ed2d81'
const CHA_LISBON_GOOGLE_ID = 'ChIJRca20oM0GQ0RHo5JLE9vhbI'
const CHA_PORTO_GOOGLE = {
  id: 'ChIJsavhfABlJA0RT5ByMeVSvOM', // Rua da Restauração 309, 4050-506 Porto
  lat: 41.1457063,
  lng: -8.6236988,
}

async function main() {
  const client = await db.connect()
  try {
    await client.query('BEGIN')

    const { rows: sundayOnly } = await client.query<{ place_id: string; name: string; place_type: string }>(`
      SELECT oh.place_id, p.name, p.place_type
        FROM opening_hours oh JOIN places p ON p.id = oh.place_id
       GROUP BY oh.place_id, p.name, p.place_type
      HAVING count(*) FILTER (WHERE oh.day_of_week = 0 AND NOT oh.is_closed
                                AND oh.opens_at = '00:00' AND oh.closes_at IN ('23:59', '00:00')) = 1
         AND count(*) FILTER (WHERE oh.day_of_week <> 0 AND NOT oh.is_closed) = 0
    `)
    // Only hotels are taken at their word: a 24-hour restaurant or safari is
    // not credible, so those join the "hours unknown" group below.
    const allDay = sundayOnly.filter((r) => r.place_type === 'hotel')
    const { rows: closedRows } = await client.query<{ place_id: string; name: string }>(`
      SELECT oh.place_id, p.name
        FROM opening_hours oh JOIN places p ON p.id = oh.place_id
       GROUP BY oh.place_id, p.name
      HAVING bool_and(oh.is_closed)
         AND max(oh.created_at) < '2026-03-13'
    `)
    const allClosed = [...closedRows, ...sundayOnly.filter((r) => r.place_type !== 'hotel')]
    const ids = [...allDay, ...allClosed].map((r) => r.place_id)

    const { rows: hoursBackup } = await client.query(
      `SELECT * FROM opening_hours WHERE place_id = ANY($1::uuid[]) ORDER BY place_id, day_of_week, slot_order`, [ids])
    const { rows: chaBackup } = await client.query(
      `SELECT id, name, google_place_id, google_maps_url, google_rating, google_rating_count, latitude, longitude
         FROM places WHERE id = $1`, [CHA_PORTO_ID])

    console.log(`hotels: 24h stored as Sunday only (${allDay.length}):`, allDay.map((r) => r.name).join(', '))
    console.log(`hours cleared (${allClosed.length}):`, allClosed.map((r) => r.name).join(', '))
    console.log('Companhia Portugueza do Chá (Porto) before:', chaBackup[0])

    if (chaBackup[0]?.google_place_id !== CHA_LISBON_GOOGLE_ID) {
      throw new Error('Companhia Portugueza do Chá no longer holds the Lisbon Google id: re-check before fixing')
    }

    if (!CONFIRM) {
      await client.query('ROLLBACK')
      console.log('\nDry run. Re-run with --confirm to write.')
      return
    }

    const dir = resolve(__dirname, '../../../../docs/data-fixes')
    mkdirSync(dir, { recursive: true })
    const backupPath = resolve(dir, '2026-12-08-hours-and-cha-backup.json')
    writeFileSync(backupPath, JSON.stringify({ openingHours: hoursBackup, companhiaPortuguezaDoCha: chaBackup }, null, 2))
    console.log('backup:', backupPath)

    const allDayIds = allDay.map((r) => r.place_id)
    await client.query(`DELETE FROM opening_hours WHERE place_id = ANY($1::uuid[])`, [allDayIds])
    await client.query(`
      INSERT INTO opening_hours (place_id, day_of_week, opens_at, closes_at, is_closed, slot_order)
      SELECT p, d, '00:00', '23:59', false, 0
        FROM unnest($1::uuid[]) p CROSS JOIN generate_series(0, 6) d
    `, [allDayIds])

    await client.query(`DELETE FROM opening_hours WHERE place_id = ANY($1::uuid[])`, [allClosed.map((r) => r.place_id)])

    await client.query(`
      UPDATE places
         SET google_place_id = $2, latitude = $3, longitude = $4,
             google_maps_url = 'https://www.google.com/maps/place/?q=place_id:' || $2,
             google_rating = NULL, google_rating_count = NULL, updated_at = now()
       WHERE id = $1
    `, [CHA_PORTO_ID, CHA_PORTO_GOOGLE.id, CHA_PORTO_GOOGLE.lat, CHA_PORTO_GOOGLE.lng])

    await client.query('COMMIT')
    console.log('\nWritten.')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
    await db.end()
  }
}

main().catch((err) => { console.error(err); process.exit(1) })
