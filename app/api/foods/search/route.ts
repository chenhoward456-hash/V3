import { NextRequest, NextResponse } from 'next/server'
import foodsData from '@/data/libraries/foods-tfda.json'
import commonData from '@/data/libraries/food-common.json'
import unitsData from '@/data/libraries/food-units.json'
import { EATOUT_FOODS, EATOUT_UNITS } from '@/data/libraries/food-eatout'
import { searchFoods, FOOD_QUERY_MAX_LEN, type FoodItem, type CommonFoodGroup, type FoodUnit } from '@/lib/food-search'

/**
 * GET /api/foods/search?q=雞胸
 * 食藥署食品營養成分資料集（靜態檔，模組層載入一次）＋常見外食估算（data/libraries/food-eatout.ts）的本地搜尋。
 * 公開營養資料：不連 Supabase、不需要 clientId、不打任何外部 API。
 * 回傳每 100g 的 kcal／P／C／F；有份量單位（data/libraries/food-units.json）的多帶 units；
 * 常見外食多帶 estimated: true（介面標「估算」）。q 空或超過 30 字回空陣列。
 */
const FOODS: readonly FoodItem[] = [...(foodsData as unknown as FoodItem[]), ...EATOUT_FOODS]
const COMMON = commonData as unknown as readonly CommonFoodGroup[]
const UNITS: Readonly<Record<string, FoodUnit[]>> = { ...(unitsData as unknown as Record<string, FoodUnit[]>), ...EATOUT_UNITS }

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
        ...(f.estimated ? { estimated: true } : {}),
        ...(UNITS[f.id]?.length ? { units: UNITS[f.id] } : {}),
      }))
    : []
  return NextResponse.json(
    { foods },
    { headers: { 'Cache-Control': 'public, max-age=3600, s-maxage=86400' } }
  )
}
