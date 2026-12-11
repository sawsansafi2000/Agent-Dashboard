'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const http=require('node:http');
const {normalizeTask,inferFiles,runLocalModel}=require('../src/codingAgent.cjs');
const {runSandboxed}=require('../src/codingSandbox.cjs');
const {createWorktree,remove}=require('../src/gitCodingWorkspace.cjs');
const {validateUnifiedDiff}=require('../src/patchEngine.cjs');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

test('coding task is bounded and explicitly reports mode',()=>{
 const task=normalizeTask({title:'Patch prüfen',prompt:'Bitte aktualisiere src/example.ts kontrolliert.',mode:'deterministic'});
 assert.equal(task.mode,'deterministic');
 assert.throws(()=>normalizeTask({title:'x',prompt:'kurz'}),/Titel/);
});

test('coding agent infers long TypeScript extensions and owner UI context',()=>{
 assert.ok(inferFiles('Bitte ändere src/Example.tsx und prüfe es.').includes('src/Example.tsx'));
 assert.ok(inferFiles('Verbessere den privaten Admin- und Copilot-Bereich.').includes('public/admin-dev.html'));
});

test('local llama.cpp coding provider uses the compact completion API',async()=>{
 const server=http.createServer((request,response)=>{let body='';request.setEncoding('utf8');request.on('data',chunk=>{body+=chunk});request.on('end',()=>{assert.equal(request.url,'/completion');assert.equal(JSON.parse(body).stream,false);response.setHeader('content-type','application/json');response.end(JSON.stringify({content:'diff --git a/example.ts b/example.ts'}));});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const previousProvider=process.env.LOCAL_CODER_PROVIDER;const previousBase=process.env.OLLAMA_BASE_URL;
 try{const address=server.address();process.env.LOCAL_CODER_PROVIDER='llama-cpp';process.env.OLLAMA_BASE_URL=`http://127.0.0.1:${address.port}`;const result=await runLocalModel('Patch erzeugen');assert.match(result.response,/diff --git/);assert.equal(result.costCents,0);}finally{if(previousProvider===undefined)delete process.env.LOCAL_CODER_PROVIDER;else process.env.LOCAL_CODER_PROVIDER=previousProvider;if(previousBase===undefined)delete process.env.OLLAMA_BASE_URL;else process.env.OLLAMA_BASE_URL=previousBase;await new Promise(resolve=>server.close(resolve));}
});

test('isolated worktree fallback can operate without a Git metadata directory',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'nv-worktree-fallback-'));
 try {await fs.writeFile(path.join(root,'example.txt'),'baseline\n'); const workspace=await createWorktree(root);assert.equal(workspace.isolatedFallback,true);await remove(workspace);} finally {await fs.rm(root,{recursive:true,force:true});}
});

test('patch validation blocks denied paths and malformed input',()=>{
 assert.throws(()=>validateUnifiedDiff('hello'),/keine Dateidiffs/);
 assert.throws(()=>validateUnifiedDiff('diff --git a/.env b/.env\n'),/nicht zulässig/);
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
