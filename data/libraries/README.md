# 靜態資料庫（食物庫／動作庫）

執行期只讀這兩個檔，不連 DB、不打任何外部或付費 API。一次性從整理好的種子檔精簡產生（只留介面需要的欄位、數字保留 1 位小數，數值未修改）。

## foods-tfda.json — 2,213 筆

- 來源：衛生福利部食品藥物管理署「食品營養成分資料集」 https://data.gov.tw/dataset/8543 ，**2026-10-05 版**（2,116 樣品＋97 平均值）。
- 授權：[政府資料開放授權條款第 1 版](https://data.gov.tw/license)（可商用，需標示來源）。介面上已標「營養資料來源：衛生福利部食品藥物管理署」。
- 欄位（皆為每 100g）：`id`（食藥署整合編號）、`name`、`aliases`（俗名）、`kcal`、`protein`、`carbs`、`fat`、`needsReview`。
- `needsReview: true`（78 筆）：資料集的熱量和 4P+4C+9F 對不上，介面標「數值待確認」、搜尋排在同級結果後面。
- 有些欄位是 `null`（資料集未提供，例：糖類的蛋白質），加進一餐時當 0。
- 搜尋：`lib/food-search.ts`（`/api/foods/search`）。

## food-common.json — 常用名對照（V3 自編，116 組，不是食藥署資料）

- 欄位：`label`（日常名）、`terms`（觸發詞）、`ids`（對應 foods-tfda.json 的 `id`）。查詢字等於某個 term 或是 term 的開頭 → 該組依序置頂，介面第一行顯示日常名（例：「去皮清肉(肉雞)」顯示為「雞胸肉」）。

## food-units.json — 份量單位（63 個品項；2026-12-01 加手搖飲中杯／大杯、咖啡、米漿杯量，src＝V3 估計）

- 格式：key＝foods-tfda.json 的 `id`（source_id），值＝`[{ label, g, src }]`。例：`"A0550601": [{ "label": "1 碗", "g": 160, "src": "衛福部食物代換表" }, { "label": "半碗", "g": 80, … }]`。
- `src`（來源）：`衛福部食物代換表`／`食藥署每單位重`／`V3 估計`（V3 自己估的，可帶括號說明，例：「V3 估計（市售盒裝約 300g）」）。介面上 `V3 估計` 開頭的單位會在換算克數旁標「約」。
- 用法：`/api/foods/search` 每筆有單位才多帶 `units`；記一餐選了食物後先給單位膠囊（預設第一個、數量 1、±0.5），一律可切「用克數」。換算後仍以克數 × 每 100g 算 P/C/F。

## food-eatout.ts — 常見外食（估算，V3 自編，119 筆，不是食藥署資料）

- 2026-12-01 擴充 104 筆（貝果、厚片、早餐店吐司／漢堡、超商即食雞胸／烤地瓜／希臘優格、小吃、丼飯、手搖飲、糙米／五穀飯…）。每筆 `ref` 寫數字來源：①食藥署食材依份量相加（例：土司 60g＋荷包蛋 50g＋…）②USDA FoodData Central FNDDS 2021-2023（公眾領域，例：貝果 FDC 2707684）每 100g × 份量 ③常見份量估算（寫依據）。

- 蛋餅、便當、滷肉飯、茶葉蛋、御飯糰、乳清、無糖豆漿、陽春麵、水餃這類食藥署資料集裡沒有的外食。每筆填「一份幾克＋這一份的 P/C/F」（保守常見估算，依據寫在檔案註解），換算成每 100g 跟 foods-tfda.json 合併搜尋；kcal＝P×4＋C×4＋F×9。
- 單位 `src`＝`常見外食估算`（介面標「約」）；搜尋結果帶 `estimated: true`，介面標灰色「估算」、直接顯示一份的數字。`aliases` 讓「蛋餅」「便當」「乳清」「飯糰」完全相符。
- 選食物時的預設單位：最像「一餐一份」的優先（份／碗／杯／顆／個／片／根／條 ＞ 其他 ＞ 湯匙／茶匙／小匙／大匙），見 `lib/food-search.ts` 的 `defaultUnitIndex`；數量 ±1（1 往下才到 0.5）。

## 自訂食物（不在這個資料夾）

- 學員自己新增的食物只存在該手機的瀏覽器 localStorage（`v3:customFoods:<clientId>`，最多 50 筆），邏輯在 `lib/custom-foods.ts`。數值是「每份」P/C/F（kcal 沒填用 P×4+C×4+F×9）。
- `migrations/20261130b_client_custom_foods.sql` 尚未套用；套用後再搬到 DB。

## exercises.json — 178 個常用動作

- 中文名稱：V3 `lib/volume-audit.ts` 的動作名稱，Howard 定稿；舊寫法放在 `aliases`。
- 英文名、器材、肌群參考：[yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db)（Unlicense，公眾領域）。**不含圖片**（圖片原始出處未確認）。
- 欄位：`name_zh`、`name_en`、`muscle_group`、`equipment_zh`、`aliases`。
- 用途：記組畫面「加動作」本地自動完成；存檔仍寫名稱字串（`name_zh`）。

## 之後

`migrations/20261130_food_exercise_library.sql`（foods / exercises / meal_entries / saved_meals）尚未套用；套用後再把每餐明細寫進 `meal_entries`。
