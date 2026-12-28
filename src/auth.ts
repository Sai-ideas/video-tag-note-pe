import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

export interface AccessEnv {
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
  OWNER_EMAIL?: string
}

const signingKeys = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

export async function authorize(
  request: Request,
  env: AccessEnv,
  getKeys: (issuer: string) => JWTVerifyGetKey = getAccessKeys,
): Promise<number | null> {
  const team = env.ACCESS_TEAM_DOMAIN?.trim().toLowerCase()
  const audience = env.ACCESS_AUD?.trim()
  const owner = env.OWNER_EMAIL?.trim().toLowerCase()
  if (!team || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !audience || !owner) {
    return 503
  }

  const token = request.headers.get('Cf-Access-Jwt-Assertion')
  if (!token) return 401

  const issuer = `https://${team}`
  try {
    const { payload } = await jwtVerify(token, getKeys(issuer), {
      issuer,
      audience,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub', 'email'],
    })
    const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : ''
    return email === owner ? null : 403
  } catch {
    return 401
  }
}

function getAccessKeys(issuer: string) {
  let keys = signingKeys.get(issuer)
  if (!keys) {
    keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer))
    signingKeys.set(issuer, keys)
  }
  return keys
}
