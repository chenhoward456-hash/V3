/** RFC 9728：MCP 端點（/api/mcp）的受保護資源 metadata → 告訴 Claude 去哪裡登入（見 lib/mcp/oauth.ts） */
import { protectedResourceMetadata, issuerFor } from '@/lib/mcp/oauth'
import { oauthJson, preflight } from '@/lib/mcp/oauth-http'

export const dynamic = 'force-dynamic'
export async function GET(req: Request) { return oauthJson(protectedResourceMetadata(issuerFor(req))) }
export async function OPTIONS() { return preflight() }
