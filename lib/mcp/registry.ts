/** MCP 工具：第一階段 6 個記錄工具（只新增）＋第二階段（2026-12-12）查詢／改／刪／每週總結 */
import { searchFoodsTool, resolveExerciseTool } from './tools/read'
import { logMealTool } from './tools/meal'
import { logWeightTool } from './tools/weight'
import { logTrainingSessionTool, logSetsTool } from './tools/training'
import {
  listMyRecordsTool, getWeeklySummaryTool, deleteMealTool, updateSetTool, deleteSetsTool,
  updateTrainingSessionTool, updateWeightTool, deleteWeightTool,
} from './tools/edit'
import type { ToolDef } from './types'

export const TOOLS: readonly ToolDef[] = [
  searchFoodsTool,
  resolveExerciseTool,
  listMyRecordsTool,
  getWeeklySummaryTool,
  logMealTool,
  logSetsTool,
  logTrainingSessionTool,
  logWeightTool,
  deleteMealTool,
  updateSetTool,
  deleteSetsTool,
  updateTrainingSessionTool,
  updateWeightTool,
  deleteWeightTool,
]

export const TOOL_BY_NAME = new Map(TOOLS.map(t => [t.name, t]))
