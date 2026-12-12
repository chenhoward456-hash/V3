/** RFC 8414：OAuth 授權伺服器 metadata（V3 MCP 自訂連接器用，見 lib/mcp/oauth.ts） */
import { authServerMetadata, issuerFor } from '@/lib/mcp/oauth'
import { oauthJson, preflight } from '@/lib/mcp/oauth-http'

export const dynamic = 'force-dynamic'
export async function GET(req: Request) { return oauthJson(authServerMetadata(issuerFor(req))) }
export async function OPTIONS() { return preflight() }
