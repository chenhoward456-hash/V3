-- ============================================================
-- 學員自訂食物（client_custom_foods）
-- ============================================================
-- ⚠️ 尚未套用（只放檔）。目前程式只把自訂食物存在瀏覽器 localStorage
--    （key: v3:customFoods:<clientId>，見 lib/custom-foods.ts），不讀寫這張表。
--    套用後再做「搬到 DB、換手機也帶得走」。
--
-- 純 additive：只 CREATE TABLE / INDEX IF NOT EXISTS，不 ALTER / DROP 任何既有表。
-- RLS：開啟、刻意「不建」任何 policy → 一律經 API 用 service role 存取。
-- client_id FK → clients(id) ON DELETE CASCADE（刪學員連帶刪掉自訂食物）。
-- 數值：protein/carbs/fat/kcal 都是「每份」；serving_g＝每份克數（可空＝只有「1 份」）。
-- ============================================================

CREATE TABLE IF NOT EXISTS client_custom_foods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid REFERENCES clients(id) ON DELETE CASCADE,
  name text NOT NULL,
  serving_g numeric,
  protein_g numeric NOT NULL,
  carbs_g numeric NOT NULL,
  fat_g numeric NOT NULL,
  kcal numeric,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_client_custom_foods_client_id ON client_custom_foods (client_id);

ALTER TABLE client_custom_foods ENABLE ROW LEVEL SECURITY;
