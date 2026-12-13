'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {analyzeSource,executeCodeTask}=require('./codeAgent.cjs');

test('user code agent reports secrets and unsafe execution without running code',()=>{
 const source='const apiKey="abcdefghijklmnopqrstuvwxyz";\nconsole.log(apiKey);\nexec(input);\n';
 const analysis=analyzeSource(source,'javascript');
 assert.equal(analysis.summary.errors,1);
 assert.ok(analysis.summary.warnings>=2);
 assert.ok(analysis.diagnostics.some(item=>item.id==='generic-secret'));
 assert.ok(analysis.diagnostics.some(item=>item.id==='dangerous-execution'));
});

test('user code review includes deterministic diagnostics',()=>{
 const result=executeCodeTask({title:'Sicherheitsreview',taskType:'review',language:'javascript',instructions:'Prüfe den Code auf gefährliche Ausführung und gespeicherte Secrets.',source:'const token="long-secret-value";\nprocess.exit(0);'});
 assert.equal(result.status,'completed');assert.ok(result.analysis.summary.errors>=1);assert.match(result.result,/mögliches secret/i);assert.equal(result.costCents,0);
});
