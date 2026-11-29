-- ============================================================
-- 食物庫／動作庫＋每餐明細（階段 L）
-- ============================================================
-- ⚠️ 尚未套用；套用後再接 meal_entries。
--    目前程式（階段 L-lite）只讀 repo 內靜態檔 data/libraries/*.json，
--    記一餐仍走 PATCH /api/nutrition-logs mode:'add'，不依賴下列任何表。
--
-- 純 additive：只 CREATE TABLE / INDEX IF NOT EXISTS，不 ALTER / DROP 任何既有表。
-- RLS：全部開啟、刻意「不建」任何 anon / authenticated policy
--      → 一律經 API 用 service role 存取（同 progress_photos）。
--      不要照抄 training_sets 那幾條過寬的規則。
-- client_id 一律 FK → clients(id) ON DELETE CASCADE（刪學員會連帶刪掉明細，同其他學員表）。
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ── foods：食藥署營養成分（tfda_nutrient）／包裝食品（tfda_packaged）／學員自訂（custom）
--    營養數值一律「每 100g」
CREATE TABLE IF NOT EXISTS foods (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('tfda_nutrient', 'tfda_packaged', 'custom')),
  source_ref TEXT,                    -- 食藥署整合編號（例 A0550601）；custom 可空
  name TEXT NOT NULL,
  aliases TEXT[] NOT NULL DEFAULT '{}',
  brand TEXT,
  category TEXT,
  kcal NUMERIC(7,1),
  protein_g NUMERIC(6,1),
  carb_g NUMERIC(6,1),
  fat_g NUMERIC(6,1),
  sodium_mg NUMERIC(8,1),
  fiber_g NUMERIC(6,1),
  sugar_g NUMERIC(6,1),
  satfat_g NUMERIC(6,1),
  serving_g NUMERIC(7,1),
  serving_label TEXT,
  owner_client_id UUID REFERENCES clients(id) ON DELETE CASCADE,  -- 只有 custom 才有
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, source_ref)
);

CREATE INDEX IF NOT EXISTS idx_foods_name_trgm ON foods USING GIN (name gin_trgm_ops);
-- aliases 是 text[]：trgm 不能直接吃陣列，用 array_to_string 的 expression index
-- （要 IMMUTABLE 包一層，否則 CREATE INDEX 會失敗）
CREATE OR REPLACE FUNCTION foods_aliases_text(a TEXT[]) RETURNS TEXT
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT array_to_string(a, ' ') $$;
CREATE INDEX IF NOT EXISTS idx_foods_aliases_trgm ON foods USING GIN (foods_aliases_text(aliases) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_foods_owner ON foods (owner_client_id) WHERE owner_client_id IS NOT NULL;

ALTER TABLE foods ENABLE ROW LEVEL SECURITY;

-- ── exercises：常用動作（name_zh 是學員看到、也是寫進 training_sets.exercise_name 的字串）
CREATE TABLE IF NOT EXISTS exercises (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name_zh TEXT NOT NULL UNIQUE,
  name_en TEXT,
  aliases TEXT[] NOT NULL DEFAULT '{}',
  muscle_group TEXT,                  -- 沿用 lib/training-progress.ts 的值
  equipment TEXT,
  is_compound BOOLEAN,
  source TEXT,                        -- 例 'v3+free-exercise-db'
  license TEXT,                       -- 例 'Unlicense'
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE exercises ENABLE ROW LEVEL SECURITY;

-- ── meal_entries：每餐明細（一食物一列）；加總應 = 當天 nutrition_logs 總數（差額列「其他」）
CREATE TABLE IF NOT EXISTS meal_entries (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  eaten_at TIMESTAMPTZ,
  food_id UUID REFERENCES foods(id) ON DELETE SET NULL,
  name TEXT NOT NULL,                 -- 快照：食物改名/刪掉後明細仍看得懂
  grams NUMERIC(7,1),
  kcal NUMERIC(7,1),
  protein_g NUMERIC(6,1),
  carb_g NUMERIC(6,1),
  fat_g NUMERIC(6,1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_meal_entries_client_date ON meal_entries (client_id, date);

ALTER TABLE meal_entries ENABLE ROW LEVEL SECURITY;

-- ── saved_meals：常用餐（④「最近記過」）
CREATE TABLE IF NOT EXISTS saved_meals (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{food_id, name, grams, kcal, protein_g, carb_g, fat_g}]
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_saved_meals_client ON saved_meals (client_id);

ALTER TABLE saved_meals ENABLE ROW LEVEL SECURITY;

-- 刻意沒有任何 CREATE POLICY。
