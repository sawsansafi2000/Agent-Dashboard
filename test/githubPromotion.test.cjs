'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const test=require('node:test');
const {promoteToGitHub,createWorktree,commit,remove}=require('../src/gitCodingWorkspace.cjs');

test('GitHub promotion remains disabled without dedicated token',async()=>{
 const previous={token:process.env.GITHUB_AUTOMATION_TOKEN,repo:process.env.GITHUB_REPOSITORY,promotion:process.env.GITHUB_PROMOTION_ENABLED};
 delete process.env.GITHUB_AUTOMATION_TOKEN;process.env.GITHUB_REPOSITORY='owner/repo';process.env.GITHUB_PROMOTION_ENABLED='true';process.env.GITHUB_BRANCH_PROTECTION_VERIFIED='true';
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'nv-promotion-'));
 try{await fs.writeFile(path.join(root,'a.txt'),'x\n');const workspace=await createWorktree(root);const result=await promoteToGitHub(workspace,{id:'run',commitId:'x',costCents:0},'test');assert.equal(result.enabled,false);await remove(workspace);}finally{await fs.rm(root,{recursive:true,force:true});if(previous.token===undefined)delete process.env.GITHUB_AUTOMATION_TOKEN;else process.env.GITHUB_AUTOMATION_TOKEN=previous.token;if(previous.repo===undefined)delete process.env.GITHUB_REPOSITORY;else process.env.GITHUB_REPOSITORY=previous.repo;if(previous.promotion===undefined)delete process.env.GITHUB_PROMOTION_ENABLED;else process.env.GITHUB_PROMOTION_ENABLED=previous.promotion;}
});
