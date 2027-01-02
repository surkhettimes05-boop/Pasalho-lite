// Build in an isolated checkout. Never run database migrations in a Worker build.
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const schema='prisma/schema.prisma',client='src/lib/db.ts';
const originalSchema=readFileSync(schema,'utf8'),originalClient=readFileSync(client,'utf8');
const workerSchema=originalSchema.replace(/runtime\s*=\s*"nodejs"/,'runtime = "cloudflare"');
if(workerSchema===originalSchema)throw new Error('Unexpected Prisma runtime. Review the Worker build.');
const run=cmd=>execFileSync('npm',['run',cmd],{stdio:'inherit'});
try{
 writeFileSync(schema,workerSchema);
 writeFileSync(client,readFileSync('scripts/cloudflare-db.template','utf8'));
 run('prisma:generate');
 run('typecheck');
 run('cloudflare:bundle');
}finally{
 writeFileSync(schema,originalSchema);
 writeFileSync(client,originalClient);
 run('prisma:generate');
}
