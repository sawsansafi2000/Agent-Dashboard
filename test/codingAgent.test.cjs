'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {normalizeTask}=require('../src/codingAgent.cjs');
const {runSandboxed}=require('../src/codingSandbox.cjs');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

test('coding task is bounded and explicitly reports mode',()=>{
 const task=normalizeTask({title:'Patch prüfen',prompt:'Bitte aktualisiere src/example.ts kontrolliert.',mode:'deterministic'});
 assert.equal(task.mode,'deterministic');
 assert.throws(()=>normalizeTask({title:'x',prompt:'kurz'}),/Titel/);
});

test('sandbox excludes secrets from copied workspace and inherited environment',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'nv-sandbox-'));
 const old=process.env.TEST_SECRET; process.env.TEST_SECRET='never-inherit';
 try{
  await fs.writeFile(path.join(root,'.env'),'SECRET=value');
  await fs.writeFile(path.join(root,'package.json'),'{}');
  const result=await runSandboxed(root,process.execPath,['-e','try{require("fs").accessSync(".env");process.exit(2)}catch(error){if(error.code!=="ENOENT")throw error}console.log(process.env.TEST_SECRET||"clean")'],5000);
  assert.equal(result.exitCode,0,result.output);
  assert.match(result.output,/clean/);
  assert.equal(result.secretsInherited,false);
 } finally {if(old===undefined)delete process.env.TEST_SECRET;else process.env.TEST_SECRET=old;await fs.rm(root,{recursive:true,force:true});}
});
