import express from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { q } from './db';
import { ops, call, User } from './ops';

const prod = process.env.NODE_ENV === 'production';
const secret = process.env.APP_SECRET || (prod ? '' : 'dev-secret'), password = process.env.DEMO_PASSWORD || (prod ? '' : 'demo1234');
if (!secret || !password) throw new Error('APP_SECRET and DEMO_PASSWORD are required');
const sign = (id: number) => `${id}.${createHmac('sha256', secret).update(`${id}:${password}`).digest('hex')}`;
async function auth(token = ''): Promise<User | undefined> {
  const id = parseInt(token) || 0, a = Buffer.from(token), b = Buffer.from(sign(id));
  if (a.length === b.length && timingSafeEqual(a, b)) return (await q('select * from users where id=$1', [id]))[0];
}
const app = express(); app.use(express.json({ limit: '50kb' })); app.use(express.static('public'));
app.use((_, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.get('/api/health', (_, res) => res.json({ status: 'ok' }));

app.post('/api/login', async (req, res) => {
  const [u] = await q('select * from users where email=$1', [String(req.body.email)]);
  if (!u || req.body.password !== password) return void res.status(401).json({ error: 'Wrong email or password' });
  const token = sign(u.id), base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  res.json({ user: u, token, mcpUrl: `${base}/mcp/${token}` });
});
app.post('/api/:op', async (req, res) => {
  const u = await auth(req.get('authorization')?.slice(7));
  if (!u) return void res.status(401).json({ error: 'Please sign in' });
  try { res.json(await call(req.params.op, req.body, u)) } catch (e: any) { res.status(400).json({ error: e.message }) }
});
app.all(['/mcp', '/mcp/:token'], async (req, res) => {
  const u = await auth(req.params.token ?? req.get('authorization')?.slice(7));
  if (!u) return void res.status(401).json({ error: 'Invalid MCP token' });
  if (req.method !== 'POST') return void res.status(405).end();
  const server = new McpServer({ name: 'spendflow', version: '1.0.0' });
  for (const [name, op] of Object.entries(ops))
    server.registerTool(name, { description: op.d, inputSchema: op.s }, async (args: any) => {
      try { return { content: [{ type: 'text' as const, text: JSON.stringify(await call(name, args, u)) }] } }
      catch (e: any) { return { isError: true, content: [{ type: 'text' as const, text: e.message }] } }
    });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close() });
  await server.connect(transport); await transport.handleRequest(req, res, req.body);
});
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`SpendFlow on ${port}`));
