import https from 'node:https'
export async function signer() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, [
    'sign',
    'verify'
  ])
  return {
    publicKey: Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString(
      'base64url'
    ),
    async sign(message) {
      const bytes = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-384' },
        pair.privateKey,
        Buffer.from(message)
      )
      return Buffer.from(bytes).toString('base64url')
    }
  }
}

// 使用测试目录中独立信任的证书，保留 TLS 主机名和证书校验。
export function request(ca, url, { method = 'GET', headers, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { ca, headers, method, agent: false }, (response) => {
      const chunks = []
      response.on('data', (c) => chunks.push(c))
      response.on('end', () =>
        resolve(new Response(Buffer.concat(chunks), { status: response.statusCode }))
      )
    })
    req.on('error', reject)
    req.end(body)
  })
}
