import { describe, it, expect } from 'vitest'
import { planPrimaryCategory, setPrimaryCategory, type CategoryRowState } from '../primary-category'

const ALOJ = 'cat-alojamento'
const GASTRO = 'cat-gastronomy'
const BARES = 'sub-bares'

// ARRIBAS SINTRA HOTEL as stored in production.
const ARRIBAS: CategoryRowState[] = [
  { category_id: ALOJ, subcategory_id: null, is_primary: true },
  { category_id: GASTRO, subcategory_id: BARES, is_primary: false },
]

describe('planPrimaryCategory', () => {
  it('writes nothing when the primary does not change', () => {
    expect(planPrimaryCategory(ARRIBAS, ALOJ, null)).toEqual({ kind: 'unchanged' })
  })

  it('promotes a pair that is already a secondary row instead of inserting it again', () => {
    expect(planPrimaryCategory(ARRIBAS, GASTRO, BARES)).toEqual({ kind: 'promote' })
  })

  it('inserts a pair the place does not have', () => {
    expect(planPrimaryCategory(ARRIBAS, GASTRO, null)).toEqual({ kind: 'insert' })
  })
})

describe('setPrimaryCategory', () => {
  function recorder(rows: CategoryRowState[]) {
    const sql: string[] = []
    return {
      sql,
      client: {
        query: async (q: string) => {
          sql.push(q.replace(/\s+/g, ' ').trim())
          return { rows: q.includes('SELECT') ? rows : [] }
        },
      },
    }
  }

  it('never INSERTs a pair that already exists (the save used to roll back)', async () => {
    const r = recorder(ARRIBAS)
    await setPrimaryCategory(r.client, 'arribas', GASTRO, BARES)
    expect(r.sql.some((q) => q.startsWith('INSERT'))).toBe(false)
    expect(r.sql.some((q) => q.startsWith('UPDATE place_categories SET is_primary = true'))).toBe(true)
  })

  it('touches nothing when the primary is unchanged', async () => {
    const r = recorder(ARRIBAS)
    await setPrimaryCategory(r.client, 'arribas', ALOJ, null)
    expect(r.sql).toHaveLength(1) // only the SELECT
  })
})
