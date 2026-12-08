/** MCP 第一階段的 6 個工具（get_recent_summary 第二階段才做） */
import { searchFoodsTool, resolveExerciseTool } from './tools/read'
import { logMealTool } from './tools/meal'
import { logWeightTool } from './tools/weight'
import { logTrainingSessionTool, logSetsTool } from './tools/training'
import type { ToolDef } from './types'

export const TOOLS: readonly ToolDef[] = [
  searchFoodsTool,
  resolveExerciseTool,
  logMealTool,
  logSetsTool,
  logTrainingSessionTool,
  logWeightTool,
]

export const TOOL_BY_NAME = new Map(TOOLS.map(t => [t.name, t]))
