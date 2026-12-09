# 專案層 skills 來源（2026-12-04 安裝）

只從官方 repo 原封不動複製檔案，沒有改內容。不裝 MCP、不連資料庫。

| skill | 來源 | commit |
|---|---|---|
| supabase-postgres-best-practices | https://github.com/supabase/agent-skills/tree/main/skills/supabase-postgres-best-practices | c9be0e931b7930f7d02126d04774d904c381e7d7 |
| next-performance | https://github.com/vercel/next.js/tree/canary/skills/next-performance | 0a9c9bdf4611f3af6aa6e392a5c5235decf099e9 |

刻意沒裝（內容要求跑 npx 或安裝額外程式）：next-bundle-optimizer、next-dev-loop、
next-cache-components-adoption、next-cache-components-optimizer、
next-partial-prefetching-adoption、next-partial-prefetching-optimizer、supabase（主 skill，走 CLI/MCP）。
next-performance 裡提到可用 `npx skills add` 補裝 next-bundle-optimizer —— 不要自動執行，要 Howard 同意。
