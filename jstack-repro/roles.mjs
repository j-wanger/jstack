import {fixture} from '../tests/helpers.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const mode=process.argv[2] || 'legacy';
const x='test -f feature.txt';
const opts=mode==='three'?{checks:['true'],extra:['--playbook','feature','--done',x,'--done','test -f README.md','--done','test -s feature.txt']} : mode==='explicit'?{checks:[x],extra:['--playbook','feature','--done',x,'--done',x]} : {checks:[x,x,'true'],extra:['--playbook','feature']};
const f=fixture(['build-ok','review-land'],opts);
const p=f.taskDir+'/task.json'; const rec=JSON.parse(readFileSync(p));
if(mode==='legacy'){delete rec.doneChecks;writeFileSync(p,JSON.stringify(rec));}
const r=process.env.BASE_CLI?spawnSync(process.execPath,[process.env.BASE_CLI,'drive','t1'],{env:f.env,encoding:'utf8',timeout:120000}):null;
const d=r?{all:r.stdout+r.stderr}:f.nana('drive','t1');
console.log(JSON.stringify({mode,checks:rec.checks,done:rec.doneChecks,state:f.status().state,calls:f.calls().map(c=>c.role),output:d.all}));
