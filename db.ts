import pg from 'pg';
const url = process.env.DATABASE_URL;
if (!url && process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required');
let lite: any, pool: any;
if (url) pool = new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false } });
else lite = new (await import('@electric-sql/pglite')).PGlite();
export const q = async (s: string, p: any[] = []): Promise<any[]> => (await (pool ?? lite).query(s, p)).rows;

const tables: Record<string, string> = {
 users: 'id serial primary key, email text unique not null, name text not null, role text not null check(role in (\'employee\',\'manager\',\'finance\'))',
 departments: 'id serial primary key, name text unique not null',
 department_budgets: 'department_id int primary key references departments, limit_amount numeric(14,2) not null check(limit_amount>=0), updated_at timestamptz default now()',
 vendors: 'id serial primary key, name text not null, email text, phone text, quotation text, created_at timestamptz default now(), updated_at timestamptz default now()',
 purchase_requests: `id serial primary key, title text not null, description text, department_id int not null references departments, vendor_id int references vendors, quantity int not null check(quantity>0), amount numeric(14,2) not null check(amount>0), priority text not null, status text not null, over_budget boolean not null default false, created_by int not null references users, submitted_at timestamptz, decided_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now()`,
 approval_history: 'id serial primary key, request_id int not null references purchase_requests, user_id int not null references users, action text not null, comment text, created_at timestamptz default now()',
 expenses: 'id serial primary key, request_id int unique not null references purchase_requests, amount numeric(14,2) not null check(amount>0), category text not null, spent_on date not null default current_date, created_by int references users, created_at timestamptz default now()',
 activity_logs: 'id serial primary key, user_id int references users, action text not null, details text, created_at timestamptz default now()'
};
for (const [t, cols] of Object.entries(tables)) {
  await q(`create table if not exists ${t}(${cols})`);
  await q(`alter table ${t} enable row level security`); // blocks Supabase public API access
}
for (const [i, r] of ['employee', 'manager', 'finance'].entries())
  await q('insert into users(email,name,role) values($1,$2,$3) on conflict do nothing', [`${r}@spendflow.demo`, ['Asha', 'Ravi', 'Meera'][i], r]);
for (const [n, l] of [['IT', 500000], ['Marketing', 200000], ['HR', 100000]] as const) {
  await q('insert into departments(name) values($1) on conflict do nothing', [n]);
  await q('insert into department_budgets(department_id,limit_amount) select id,$2 from departments where name=$1 on conflict do nothing', [n, l]);
}
