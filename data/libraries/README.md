# 靜態資料庫（食物庫／動作庫）

執行期只讀這兩個檔，不連 DB、不打任何外部或付費 API。一次性從整理好的種子檔精簡產生（只留介面需要的欄位、數字保留 1 位小數，數值未修改）。

## foods-tfda.json — 2,213 筆

- 來源：衛生福利部食品藥物管理署「食品營養成分資料集」 https://data.gov.tw/dataset/8543 ，**2026-10-05 版**（2,116 樣品＋97 平均值）。
- 授權：[政府資料開放授權條款第 1 版](https://data.gov.tw/license)（可商用，需標示來源）。介面上已標「營養資料來源：衛生福利部食品藥物管理署」。
- 欄位（皆為每 100g）：`id`（食藥署整合編號）、`name`、`aliases`（俗名）、`kcal`、`protein`、`carbs`、`fat`、`needsReview`。
- `needsReview: true`（78 筆）：資料集的熱量和 4P+4C+9F 對不上，介面標「數值待確認」、搜尋排在同級結果後面。
- 有些欄位是 `null`（資料集未提供，例：糖類的蛋白質），加進一餐時當 0。
- 搜尋：`lib/food-search.ts`（`/api/foods/search`）。

## food-common.json — 常用名對照（V3 自編，32 組，不是食藥署資料）

- 欄位：`label`（日常名）、`terms`（觸發詞）、`ids`（對應 foods-tfda.json 的 `id`）。查詢字等於某個 term 或是 term 的開頭 → 該組依序置頂，介面第一行顯示日常名（例：「去皮清肉(肉雞)」顯示為「雞胸肉」）。

## exercises.json — 178 個常用動作

- 中文名稱：V3 `lib/volume-audit.ts` 的動作名稱，Howard 定稿；舊寫法放在 `aliases`。
- 英文名、器材、肌群參考：[yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db)（Unlicense，公眾領域）。**不含圖片**（圖片原始出處未確認）。
- 欄位：`name_zh`、`name_en`、`muscle_group`、`equipment_zh`、`aliases`。
- 用途：記組畫面「加動作」本地自動完成；存檔仍寫名稱字串（`name_zh`）。

## 之後

`migrations/20261130_food_exercise_library.sql`（foods / exercises / meal_entries / saved_meals）尚未套用；套用後再把每餐明細寫進 `meal_entries`。
