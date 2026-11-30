/**
 * 常見外食（估算）— V3 自編，**不是**食藥署資料。
 *
 * 為什麼有這個檔（2026-11-30 Howard 用 390 寬手機當新學員跑一天）：
 * 「蛋餅」只搜得到冷凍蛋餅皮，「便當」「雞腿便當」「乳清」都 0 筆——學員最常吃的東西食藥署資料集裡沒有。
 *
 * ⚠️ 這裡的數字全是「一份」的保守常見估算（台灣早餐店／便當店／超商的一般份量），
 *    不同店家差很多（便當的飯量、炸或滷、醬汁），只求「比沒有好、量級對」。介面一律標灰色「估算」、
 *    單位旁標「約」。要精準請學員用「自己新增」照包裝或實秤填。
 *
 * 寫法：每筆填「一份幾克＋這一份的 P/C/F」，下面換算成每 100g（跟 foods-tfda.json 同格式），
 *       kcal 一律用 P×4＋C×4＋F×9（跟記一餐畫面同公式，不會被標「數值待確認」）。
 * aliases 讓「蛋餅」「便當」「乳清」「飯糰」這種短字完全相符、排在食藥署結果前面。
 */
import type { FoodItem, FoodUnit } from '@/lib/food-search'

export const EATOUT_SRC = '常見外食估算'

interface EatoutSeed {
  id: string
  name: string
  aliases: string[]
  /** 份量單位（例：1 份、1 個、1 小碗） */
  unit: string
  /** 這一份大約幾克（飲料用 ml≈g） */
  g: number
  /** 這一份的蛋白質／碳水／脂肪（g） */
  p: number
  c: number
  f: number
}

// 估算依據（一份）：
// 蛋餅：餅皮約 70g（碳水 ~30g）＋蛋 1 顆＋油煎；起司＋1 片、鮪魚＋約 30g 鮪魚美乃滋
// 便當：白飯約 250g（碳水 ~95g）＋主菜＋3 樣配菜；炸雞腿／炸排骨／控肉油脂由低到高
// 小碗飯：飯約 150g＋肉燥或雞絲
// 茶葉蛋：一顆約 55g；御飯糰：超商鮪魚口味標示約 220–240 kcal
// 乳清：一般 1 匙約 30g，約 P24 C3 F1.5（品牌差異大，以包裝為準）
// 無糖豆漿：大杯約 500ml，每 100ml 約 P3.5 C1.4 F1.8
// 陽春麵：麵約 200g（熟）＋湯；水餃：一顆約 25g（豬肉高麗菜）
const SEEDS: EatoutSeed[] = [
  { id: 'EO0001', name: '原味蛋餅', aliases: ['蛋餅', '早餐店蛋餅'], unit: '1 份', g: 130, p: 9, c: 32, f: 11 },
  { id: 'EO0002', name: '起司蛋餅', aliases: ['蛋餅', '起士蛋餅'], unit: '1 份', g: 150, p: 13, c: 32, f: 16 },
  { id: 'EO0003', name: '鮪魚蛋餅', aliases: ['蛋餅'], unit: '1 份', g: 160, p: 15, c: 33, f: 16 },
  { id: 'EO0004', name: '雞腿便當', aliases: ['便當', '炸雞腿便當'], unit: '1 個', g: 550, p: 40, c: 110, f: 30 },
  { id: 'EO0005', name: '排骨便當', aliases: ['便當', '炸排骨便當'], unit: '1 個', g: 520, p: 35, c: 110, f: 32 },
  { id: 'EO0006', name: '控肉便當', aliases: ['便當', '焢肉便當', '爌肉便當'], unit: '1 個', g: 520, p: 28, c: 105, f: 45 },
  { id: 'EO0007', name: '三寶飯', aliases: ['便當', '燒臘便當', '三寶便當'], unit: '1 個', g: 500, p: 35, c: 105, f: 30 },
  { id: 'EO0008', name: '滷肉飯（小碗）', aliases: ['滷肉飯', '魯肉飯'], unit: '1 小碗', g: 200, p: 9, c: 50, f: 14 },
  { id: 'EO0009', name: '雞肉飯（小碗）', aliases: ['雞肉飯', '火雞肉飯'], unit: '1 小碗', g: 200, p: 12, c: 52, f: 6 },
  { id: 'EO0010', name: '茶葉蛋', aliases: ['茶葉蛋'], unit: '1 顆', g: 55, p: 7, c: 1, f: 5.3 },
  { id: 'EO0011', name: '御飯糰（鮪魚）', aliases: ['飯糰', '御飯糰', '鮪魚飯糰'], unit: '1 個', g: 110, p: 6, c: 38, f: 6 },
  { id: 'EO0012', name: '乳清蛋白', aliases: ['乳清', '高蛋白', '蛋白粉', 'whey'], unit: '1 匙', g: 30, p: 24, c: 3, f: 1.5 },
  { id: 'EO0013', name: '無糖豆漿（大杯）', aliases: ['無糖豆漿', '豆漿'], unit: '1 大杯', g: 500, p: 17.5, c: 7, f: 9 },
  { id: 'EO0014', name: '陽春麵', aliases: ['陽春麵', '湯麵'], unit: '1 碗', g: 350, p: 12, c: 60, f: 6 },
  { id: 'EO0015', name: '水餃（10 顆）', aliases: ['水餃', '餃子'], unit: '10 顆', g: 250, p: 22, c: 55, f: 25 },
]

const per100 = (v: number, g: number) => Math.round((v / g) * 1000) / 10

/** 換算成每 100g（同 foods-tfda.json 格式），estimated: true */
export const EATOUT_FOODS: readonly (FoodItem & { estimated: true })[] = SEEDS.map(s => {
  const protein = per100(s.p, s.g)
  const carbs = per100(s.c, s.g)
  const fat = per100(s.f, s.g)
  return {
    id: s.id,
    name: s.name,
    aliases: s.aliases,
    kcal: Math.round((protein * 4 + carbs * 4 + fat * 9) * 10) / 10,
    protein, carbs, fat,
    needsReview: false,
    estimated: true,
  }
})

/** 份量單位（同 food-units.json 格式），src＝常見外食估算 */
export const EATOUT_UNITS: Readonly<Record<string, FoodUnit[]>> = Object.fromEntries(
  SEEDS.map(s => [s.id, [{ label: s.unit, g: s.g, src: EATOUT_SRC }]])
)
