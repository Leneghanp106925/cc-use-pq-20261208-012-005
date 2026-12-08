import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fingerprint,loadDefinition} from '../receipts/contract.js';
import {emptyRegistry,stage} from '../receipts/registry.js';
import {storeView} from '../daybook/daily.js';
import {daybook} from '../release/service.js';
import {auditView,buildView,jointChain,loadPolicy} from '../release/protect.js';
import {exportExternal,verifyExternal,externalFiles} from '../release/deliver.js';
import {plainExternal} from '../release/text.js';
import {batch} from '../scenarios/data.js';
import {cityBatches,lateWillow,ridgeBatches,D1,D2,SEAL1} from '../scenarios/partner-data.js';

const definition = loadDefinition(JSON.parse(await readFile(new URL('../scenarios/partner.json',import.meta.url))));
const regionD1 = {kind:'region',id:'city',day:D1};
const policy = {audience:'partner',minContributors:5};

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(),'external-test-'));
  t.after(() => rm(path,{recursive:true,force:true}));
  return path;
}

async function cityWorkspace(t) {
  const path = await folder(t);
  const app = daybook(path,definition);
  await app.ingestBundle(cityBatches());
  return {path,app};
}

function builtView(reports,previousDay=null) {
  return buildView({definition,scope:regionD1,reports,policy:loadPolicy(policy),previousDay});
}

test('保护策略校验门槛、受众与人数口径',() => {
  const loaded = loadPolicy({audience:'partner',minContributors:5});
  assert.equal(loaded.measure,'delivered');
  assert.equal(loaded.hash,fingerprint({audience:'partner',measure:'delivered',minContributors:5}));
  assert.equal(loadPolicy({audience:'partner',minContributors:5,measure:'delivered'}).hash,loaded.hash);
  for (const bad of [
    {audience:'partner',minContributors:1},
    {audience:'partner',minContributors:0},
    {audience:'partner',minContributors:200},
    {audience:'Partner',minContributors:5},
    {audience:'partner',minContributors:5,measure:'redeemed'},
    {audience:'partner'},
    {minContributors:5},
  ]) {
    assert.throws(() => loadPolicy(bad),{code:'INPUT'});
  }
});

test('低于门槛的分组在对外版隐去，内部沿用实际核对值，缺报未发内部版则拒绝',async t => {
  const {app} = await cityWorkspace(t);
  await assert.rejects(app.releaseExternal(regionD1,policy),{code:'NO_BASE'});
  const internal = await app.publish(regionD1);
  assert.equal(internal.report.campaigns[0].delivered,8);
  const first = await app.releaseExternal(regionD1,policy);
  assert.equal(first.view.campaigns[0].delivered,6);
  assert.equal(first.view.totals.trade.gross,7800);
  assert.equal(first.view.totals.footfall.entries,40);
  assert.deepEqual(first.view.stores[1].campaigns[0],
    {campaign:'winter',state:'protected',reason:'BELOW_THRESHOLD'});
  assert.deepEqual(first.protection.protectedCells,[{store:'willow',campaign:'winter'}]);
  assert.equal(first.basedOn.edition,internal.id);
  assert.equal((await app.releaseExternal(regionD1,policy)).id,first.id);
  assert.equal((await app.releaseExternal(regionD1,policy)).reused,true);
  const again = await app.readExternal(first.id);
  assert.equal(again.guard,undefined);
  const reread = await app.read(internal.id);
  assert.equal(reread.report.campaigns[0].delivered,8);
  assert.equal(reread.report.campaigns[0].sales,4400);
  await app.ingest(lateWillow());
  await assert.rejects(app.releaseExternal(regionD1,policy),{code:'STALE_BASE'});
  const audit = await app.auditExternal(first.id);
  assert.equal(audit.ok,true);
});

test('足量分组与有效零值照常发布，与保护隐去和缺报区分',async t => {
  const {app} = await cityWorkspace(t);
  await app.ingestBundle(ridgeBatches());
  await app.publish({kind:'store',id:'pine',day:D1});
  await app.publish({kind:'store',id:'ridge',day:D1});
  const pine = await app.releaseExternal({kind:'store',id:'pine',day:D1},policy);
  assert.equal(pine.view.stores[0].campaigns[0].state,'published');
  assert.equal(pine.view.stores[0].campaigns[0].delivered,6);
  assert.equal(pine.view.campaigns[0].scope.included.join(','),'pine');
  assert.equal(pine.view.totals.trade.gross,6500);
  const ridge = await app.releaseExternal({kind:'store',id:'ridge',day:D1},policy);
  const zeroCell = ridge.view.stores[0].campaigns[0];
  assert.equal(zeroCell.state,'published');
  assert.equal(zeroCell.delivered,0);
  assert.equal(ridge.view.campaigns[0].delivered,0);
  assert.equal(ridge.protection.protectedCells.length,0);
  const series = await app.externalSeries({kind:'store',id:'ridge',day:D1},SEAL1,'partner');
  assert.equal(series.series[0].status,'published');
  assert.equal(series.series[1].status,'unpublished');
  assert.deepEqual(series.missing,[D2,SEAL1]);
  const files = externalFiles(ridge);
  assert.match(files['cells.csv'],/"ridge","winter","发布","2026-12-06",0,0,0,0,0/);
  assert.match(files['statement.txt'],/缺报/);
  assert.match(files['statement.txt'],/保护隐去/);
});

test('迟到补报跨越门槛可再版，门槛下调但数据未变被拒绝',async t => {
  const {app} = await cityWorkspace(t);
  await app.publish(regionD1);
  const first = await app.releaseExternal(regionD1,policy);
  await assert.rejects(app.releaseExternal(regionD1,{audience:'partner',minContributors:2}),
    {code:'PROTECTION_CONFLICT'});
  const stricter = await app.releaseExternal(regionD1,{audience:'partner',minContributors:3});
  assert.equal(stricter.view.stores[1].campaigns[0].state,'protected');
  await app.ingest(lateWillow());
  const republish = await app.publish(regionD1);
  const crossed = await app.releaseExternal(regionD1,policy);
  assert.equal(crossed.number,3);
  assert.equal(crossed.previous,stricter.id);
  assert.equal(crossed.basedOn.edition,republish.id);
  assert.equal(crossed.protection.joint.checked,2);
  assert.equal(crossed.view.stores[1].campaigns[0].delivered,6);
  assert.equal(crossed.view.stores[1].campaigns[0].sales,800);
  assert.deepEqual(crossed.protection.transitions,
    [{store:'willow',campaign:'winter',from:'protected',to:'published'}]);
  const old = await app.readExternal(first.id);
  assert.equal(old.view.stores[1].campaigns[0].state,'protected');
  const diff = await app.compareExternal(first.id,crossed.id);
  assert.equal(diff.transitions.length,1);
  await assert.rejects(app.compareExternal(crossed.id,first.id),{code:'COMPARISON_SCOPE'});
  const other = await app.releaseExternal(regionD1,{audience:'public',minContributors:5});
  assert.equal(other.number,1);
  await assert.rejects(app.compareExternal(first.id,other.id),{code:'COMPARISON_SCOPE'});
});

test('跨期对照只在前后两版口径一致时给出',async t => {
  const {app} = await cityWorkspace(t);
  await app.publish(regionD1);
  await app.publish({kind:'region',id:'city',day:D2});
  const first = await app.releaseExternal(regionD1,policy);
  const second = await app.releaseExternal({kind:'region',id:'city',day:D2},policy);
  assert.equal(second.view.comparison.basis,first.id);
  assert.equal(second.view.comparison.status,'available');
  assert.equal(second.view.comparison.blocks.trade.change.gross,-5800);
  assert.equal(second.view.comparison.campaigns[0].change.sales,-1600);
  await app.ingest(lateWillow());
  await app.publish(regionD1);
  const crossed = await app.releaseExternal(regionD1,policy);
  const secondV2 = await app.releaseExternal({kind:'region',id:'city',day:D2},policy);
  assert.equal(secondV2.view.comparison.basis,crossed.id);
  assert.equal(secondV2.view.comparison.campaigns[0].status,'withheld');
  assert.equal(secondV2.view.comparison.campaigns[0].reason,'SCOPE_CHANGED');
  assert.equal(secondV2.view.comparison.blocks.footfall.change.entries,8);
  const audit = await app.auditExternal(secondV2.id);
  assert.equal(audit.ok,true);
});

test('同版并列检查能发现被改动的总量、汇总、比率与对照',() => {
  const registry = cityBatches().reduce((state,input) => stage(definition,state,input).state,emptyRegistry());
  const reports = ['pine','willow'].map(id => storeView(definition,registry,id,D1));
  const built = builtView(reports);
  const loaded = loadPolicy(policy);
  assert.deepEqual(auditView(built.view,built.protection,loaded),[]);
  const tamperedTotal = structuredClone(built);
  tamperedTotal.view.totals.trade.gross += 100;
  assert.ok(auditView(tamperedTotal.view,tamperedTotal.protection,loaded)
    .some(item => item.code==='TOTAL_MISMATCH'));
  const tamperedAggregate = structuredClone(built);
  tamperedAggregate.view.campaigns[0].delivered += 1;
  assert.ok(auditView(tamperedAggregate.view,tamperedAggregate.protection,loaded)
    .some(item => item.code==='AGGREGATE_SUM_MISMATCH'));
  const leakyRow = structuredClone(built);
  leakyRow.view.stores[1].campaigns[0] = {campaign:'winter',state:'published',through:SEAL1,
    delivered:2,opened:1,claimed:1,redeemed:1,sales:800,openRate:5000,claimRate:10000,redemptionRate:10000};
  const leakyCodes = auditView(leakyRow.view,leakyRow.protection,loaded).map(item => item.code);
  assert.ok(leakyCodes.includes('THRESHOLD_BYPASS'));
  assert.ok(leakyCodes.includes('PROTECTION_LIST_MISMATCH'));
  const dirtyCell = structuredClone(built);
  dirtyCell.view.stores[1].campaigns[0] = {campaign:'winter',state:'protected',reason:'BELOW_THRESHOLD',delivered:2};
  assert.ok(auditView(dirtyCell.view,dirtyCell.protection,loaded)
    .some(item => item.code==='PROTECTED_CELL_NOT_CLEAN'));
  const guard = built.guard.cells.find(cell => cell.store==='willow');
  const republish = {cells:built.guard.cells.map(cell => cell.store==='willow' ?
    {...cell,state:'published'} : cell)};
  const conflict = jointChain([{id:'0'.repeat(64),view:built.view,protection:built.protection,
    policy:loaded,guard:built.guard}],republish);
  assert.equal(conflict.violations[0].code,'PROTECTION_CONFLICT');
  const changed = {cells:built.guard.cells.map(cell => cell.store==='willow' ?
    {...cell,state:'published',hash:'0'.repeat(64)} : cell)};
  assert.equal(jointChain([{id:'0'.repeat(64),view:built.view,protection:built.protection,
    policy:loaded,guard:built.guard}],changed).violations.length,0);
});

test('对外下载包含说明与版本依据，复验可识别改动，内外编号空间分离',async t => {
  const path = await folder(t);
  const app = daybook(join(path,'data'),definition);
  await app.ingestBundle(cityBatches());
  const internal = await app.publish(regionD1);
  const first = await app.releaseExternal(regionD1,policy);
  const artifact = await app.readExternal(first.id);
  const out = await exportExternal(artifact,join(path,'pack'));
  const names = await readdir(out.directory);
  assert.deepEqual(names.sort(),['basis.json','campaigns.csv','cells.csv','manifest.json',
    'statement.txt','stores.csv','summary.csv']);
  const basis = JSON.parse(await readFile(join(out.directory,'basis.json'),'utf8'));
  assert.equal(basis.basedOn.edition,internal.id);
  assert.equal(basis.policy.minContributors,5);
  const verified = await verifyExternal(out.directory,artifact);
  assert.equal(verified.files.length,6);
  assert.equal((await exportExternal(artifact,join(path,'pack'))).reused,true);
  const summary = await readFile(join(out.directory,'summary.csv'),'utf8');
  assert.match(summary,/"city","2026-12-04",1,"partner",140,40,2857,7800/);
  await writeFile(join(out.directory,'cells.csv'),'corrupted');
  await assert.rejects(verifyExternal(out.directory,artifact),{code:'DELIVERY_INTEGRITY'});
  await assert.rejects(app.read(first.id),{code:'UNKNOWN_EDITION'});
  await assert.rejects(app.readExternal(internal.id),{code:'UNKNOWN_EDITION'});
  assert.match(plainExternal(artifact),/受众 partner/);
  assert.match(plainExternal(artifact),/保护隐去/);
});

test('旧存档缺少对外分区时按空分区迁移，收件与发布不受影响',async t => {
  const path = await folder(t);
  const app = daybook(path,definition);
  await app.ingest(batch('seed','pine','pos',D1));
  const file = join(path,'daybook.json');
  const document = JSON.parse(await readFile(file,'utf8'));
  delete document.payload.external;
  await writeFile(file,JSON.stringify({payload:document.payload,digest:fingerprint(document.payload)})+'\n');
  const reopened = daybook(path,definition);
  await reopened.ingestBundle(cityBatches());
  await reopened.publish(regionD1);
  const first = await reopened.releaseExternal(regionD1,policy);
  assert.equal(first.number,1);
  const saved = JSON.parse(await readFile(file,'utf8'));
  assert.ok(saved.payload.external.latest['partner/region/city/'+D1]);
});
