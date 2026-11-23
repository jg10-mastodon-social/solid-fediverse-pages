import { createServer } from 'node:http'

export function mustFindFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (addr && typeof addr === 'object') {
        const port = addr.port
        server.close((err) => (err ? reject(err) : resolve(port)))
      } else {
        server.close(() => reject(new Error('unable to determine free port')))
      }
    })
    server.on('error', reject)
  })
}
