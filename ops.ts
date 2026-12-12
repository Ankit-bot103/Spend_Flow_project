import { z } from 'zod';
import { q } from './db';
export type User = { id: number; name: string; role: string };
type Op = { d: string; roles?: string[]; write?: boolean; s: z.ZodRawShape; run: (a: any, u: User) => Promise<any> };
const fail = (m: string): never => { throw new Error(m) };
const id = z.coerce.number().int().positive(), money = z.coerce.number().positive().max(1e11), text = z.string().trim().min(1).max(500);
const MGR = ['manager', 'finance'], FIN = ['finance'];
const budgetLimit = z.coerce.number().nonnegative().max(1e11);

const dept = async (name: string) => (await q('select id from departments where lower(name)=lower($1)', [name]))[0]?.id ?? fail(`Unknown department "${name}"`);
const budgets = async () => (await q(`select d.id, d.name department, b.limit_amount::float "limit",
 coalesce(sum(coalesce(e.amount, case when r.status='Approved' then r.amount end)),0)::float used
 from departments d join department_budgets b on b.department_id=d.id
 left join purchase_requests r on r.department_id=d.id left join expenses e on e.request_id=r.id
 group by d.id,d.name,b.limit_amount order by d.name`)).map(b => ({ ...b, remaining: b.limit - b.used, overspent: b.used > b.limit }));
const exceeds = async (deptId: number, amount: number) => amount > ((await budgets()).find(b => b.id === deptId)?.remaining ?? 0);

const SELECT = `select r.*, r.amount::float amount, d.name department, v.name vendor, u.name requester from purchase_requests r
 join departments d on d.id=r.department_id join users u on u.id=r.created_by left join vendors v on v.id=r.vendor_id`;
async function get(rid: number, u: User) {
  const r = (await q(`${SELECT} where r.id=$1`, [rid]))[0];
  if (!r || (u.role === 'employee' && r.created_by !== u.id)) fail('Request not found');
  r.history = await q('select h.action,h.comment,h.created_at,u.name from approval_history h join users u on u.id=h.user_id where request_id=$1 order by h.id', [rid]);
  return r;
}
const history = (rid: number, u: User, action: string, comment?: string) =>
  q('insert into approval_history(request_id,user_id,action,comment) values($1,$2,$3,$4)', [rid, u.id, action, comment ?? null]);
async function submit(rid: number, u: User) {
  const r = await get(rid, u), over = await exceeds(r.department_id, r.amount);
  await q(`update purchase_requests set status='Pending Approval', over_budget=$2, submitted_at=now() where id=$1`, [rid, over]);
  await history(rid, u, 'Submitted', over ? 'Exceeds remaining budget: needs finance approval with a comment' : undefined);
}
async function editable(rid: number, u: User) {
  const r = await get(rid, u);
  if (r.created_by !== u.id && u.role !== 'finance') fail('Only the requester or finance can change this');
  if (!['Draft', 'Pending Approval', 'Rejected'].includes(r.status)) fail(`${r.status} requests are locked`);
  return r;
}
const fields = { title: text, description: z.string().max(2000).optional(), department: text.describe('IT, Marketing or HR'), quantity: id, amount: money.describe('TOTAL for all units, in INR'), priority: z.enum(['low', 'medium', 'high']), vendor_id: id.optional(), submit: z.boolean().optional().describe('true sends it for manager approval') };

async function decide(a: any, u: User, status: 'Approved' | 'Rejected') {
  const r = await get(a.id, u);
  if (r.status !== 'Pending Approval') fail('Request is not pending approval');
  if (r.created_by === u.id) fail('You cannot decide your own request');
  const over = await exceeds(r.department_id, r.amount);
  if (status === 'Approved' && over && (u.role !== 'finance' || !a.comment?.trim())) fail('Over budget: only finance can approve, with a justification comment');
  await q('update purchase_requests set status=$2, over_budget=$3, decided_at=now(), updated_at=now() where id=$1', [a.id, status, over]);
  await history(a.id, u, status, a.comment);
  return get(a.id, u);
}

export const ops: Record<string, Op> = {
 create_purchase_request: { d: 'Create a purchase request; flags it if over department budget', write: true, s: fields, run: async (a, u) => {
   const [r] = await q(`insert into purchase_requests(title,description,department_id,vendor_id,quantity,amount,priority,status,created_by) values($1,$2,$3,$4,$5,$6,$7,'Draft',$8) returning id`,
     [a.title, a.description ?? null, await dept(a.department), a.vendor_id ?? null, a.quantity, a.amount, a.priority, u.id]);
   if (a.submit) await submit(r.id, u);
   return get(r.id, u) } },
 list_purchase_requests: { d: 'List purchase requests', s: { status: z.string().optional() }, run: (a, u) =>
   q(`${SELECT} where ($1::text is null or r.status=$1) and ($2::int is null or r.created_by=$2) order by r.id desc`, [a.status ?? null, u.role === 'employee' ? u.id : null]) },
 get_purchase_request: { d: 'Request details and approval history', s: { id }, run: (a, u) => get(a.id, u) },
 update_purchase_request: { d: 'Edit a request. An edit returns it to Draft unless submit is true', write: true, s: { id, ...z.object(fields).partial().shape }, run: async (a, u) => {
   const r = { ...(await editable(a.id, u)) }; for (const k in a) if (a[k] !== undefined) r[k] = a[k];
   await q(`update purchase_requests set title=$2,description=$3,department_id=$4,vendor_id=$5,quantity=$6,amount=$7,priority=$8,status='Draft',over_budget=false,updated_at=now() where id=$1`,
     [a.id, r.title, r.description, a.department ? await dept(a.department) : r.department_id, r.vendor_id, r.quantity, r.amount, r.priority]);
   await history(a.id, u, 'Edited');
   if (a.submit) await submit(a.id, u);
   return get(a.id, u) } },
 delete_purchase_request: { d: 'Delete a never-submitted draft', write: true, s: { id }, run: async (a, u) => {
   const r = await editable(a.id, u);
   if (r.status !== 'Draft' || r.submitted_at) fail('Only never-submitted drafts can be deleted');
   if ((await q('select 1 from approval_history where request_id=$1', [a.id])).length) fail('Requests with audit history cannot be deleted');
   await q('delete from purchase_requests where id=$1', [a.id]); return { deleted: a.id } } },
 approve_purchase_request: { d: 'Approve a pending request (only on explicit user instruction)', roles: MGR, write: true, s: { id, comment: z.string().max(500).optional() }, run: (a, u) => decide(a, u, 'Approved') },
 reject_purchase_request: { d: 'Reject a pending request', roles: MGR, write: true, s: { id, comment: text }, run: (a, u) => decide(a, u, 'Rejected') },
 create_vendor: { d: 'Add a vendor, or edit one by passing id', write: true, s: { id: id.optional(), name: text, email: z.string().max(200).optional(), phone: z.string().max(30).optional(), quotation: z.string().max(1000).optional() }, run: async (a, u) => {
   const p = [a.name, a.email ?? null, a.phone ?? null, a.quotation ?? null];
   if (a.id && u.role === 'employee') fail('Only managers or finance can edit vendors');
   return (await q(a.id ? 'update vendors set name=$1,email=coalesce($2,email),phone=coalesce($3,phone),quotation=coalesce($4,quotation),updated_at=now() where id=$5 returning *'
     : 'insert into vendors(name,email,phone,quotation) values($1,$2,$3,$4) returning *', a.id ? [...p, a.id] : p))[0] ?? fail('Vendor not found') } },
 list_vendors: { d: 'List vendors', s: {}, run: () => q('select * from vendors order by name') },
 set_department_budget: { d: 'Create or update a department budget', roles: FIN, write: true, s: { department: text, limit: budgetLimit }, run: async a => {
   await q('insert into departments(name) select $1 where not exists(select 1 from departments where lower(name)=lower($1))', [a.department]);
   await q('insert into department_budgets(department_id,limit_amount) values($1,$2) on conflict(department_id) do update set limit_amount=$2, updated_at=now()', [await dept(a.department), a.limit]);
   return budgets() } },
 get_budget_status: { d: 'Budget, used and remaining per department', s: {}, run: budgets },
 record_expense: { d: 'Record an expense against an approved request (makes no payment)', roles: FIN, write: true, s: { request_id: id, amount: money, category: text }, run: async (a, u) => {
   const r = await get(a.request_id, u);
   if (r.status !== 'Approved') fail('Only approved requests can be expensed');
   if (a.amount > r.amount) fail('Expense exceeds the approved amount');
   const [e] = await q('insert into expenses(request_id,amount,category,created_by) values($1,$2,$3,$4) returning *', [r.id, a.amount, a.category, u.id]);
   await q(`update purchase_requests set status='Completed',updated_at=now() where id=$1`, [r.id]);
   await history(r.id, u, 'Completed'); return e } },
 generate_spending_report: { d: 'Totals, monthly, department and vendor spend, turnaround, expense list', roles: MGR, s: {}, run: async () => ({
   totals: (await q(`select (select coalesce(sum(amount),0)::float from expenses) spent, count(*) filter(where status in ('Approved','Completed'))::int approved, count(*) filter(where status='Pending Approval')::int pending, count(*) filter(where status='Rejected')::int rejected, round((avg(extract(epoch from decided_at-submitted_at))/3600)::numeric,2)::float turnaround_hours from purchase_requests`))[0],
   monthly: await q(`select to_char(spent_on,'YYYY-MM') label, sum(amount)::float value from expenses group by 1 order by 1`),
   by_department: await q('select d.name label, sum(e.amount)::float value from expenses e join purchase_requests r on r.id=e.request_id join departments d on d.id=r.department_id group by 1'),
   by_vendor: await q(`select coalesce(v.name,'No vendor') label, sum(e.amount)::float value from expenses e join purchase_requests r on r.id=e.request_id left join vendors v on v.id=r.vendor_id group by 1`),
   expenses: await q(`select e.spent_on::text date, r.title, d.name department, e.category, e.amount::float amount from expenses e join purchase_requests r on r.id=e.request_id join departments d on d.id=r.department_id order by e.id desc`),
   budgets: await budgets() }) }
};

let queue: Promise<any> = Promise.resolve(); // serialise writes so budget checks cannot race (single instance)
export function call(name: string, args: any, u: User) {
  const op = Object.hasOwn(ops, name) ? ops[name] : fail('Unknown action');
  if (op.roles && !op.roles.includes(u.role)) fail(`Your role (${u.role}) cannot do this`);
  const a = z.object(op.s).strict().parse(args ?? {});
  const run = async () => { const out = await op.run(a, u);
    if (op.write) await q('insert into activity_logs(user_id,action,details) values($1,$2,$3)', [u.id, name, JSON.stringify(a)]);
    return out };
  if (!op.write) return run();
  const next = queue.then(run); queue = next.catch(() => {}); return next;
}
