import { NextRequest, NextResponse } from 'next/server'
import foodsData from '@/data/libraries/foods-tfda.json'
import commonData from '@/data/libraries/food-common.json'
import unitsData from '@/data/libraries/food-units.json'
import { searchFoods, FOOD_QUERY_MAX_LEN, type FoodItem, type CommonFoodGroup, type FoodUnit } from '@/lib/food-search'

/**
 * GET /api/foods/search?q=雞胸
 * 食藥署食品營養成分資料集（靜態檔，模組層載入一次）的本地搜尋。
 * 公開營養資料：不連 Supabase、不需要 clientId、不打任何外部 API。
 * 回傳每 100g 的 kcal／P／C／F；有份量單位（data/libraries/food-units.json）的多帶 units；
 * q 空或超過 30 字回空陣列。
 */
const FOODS = foodsData as unknown as readonly FoodItem[]
const COMMON = commonData as unknown as readonly CommonFoodGroup[]
const UNITS = unitsData as unknown as Readonly<Record<string, FoodUnit[]>>

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams.get('q') ?? ''
  const foods = q.trim() && q.length <= FOOD_QUERY_MAX_LEN
    ? searchFoods(FOODS, q, undefined, COMMON).map(f => ({
        id: f.id,
        name: f.name,
        kcal: f.kcal,
        protein: f.protein,
        carbs: f.carbs,
        fat: f.fat,
        needsReview: !!f.needsReview,
        ...(f.commonLabel ? { commonLabel: f.commonLabel } : {}),
        ...(UNITS[f.id]?.length ? { units: UNITS[f.id] } : {}),
      }))
    : []
  return NextResponse.json(
    { foods },
    { headers: { 'Cache-Control': 'public, max-age=3600, s-maxage=86400' } }
  )
}
