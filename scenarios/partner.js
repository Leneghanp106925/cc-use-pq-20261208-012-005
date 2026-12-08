import {strict as assert} from 'node:assert';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {loadDefinition} from '../receipts/contract.js';
import {decodePacket,packetText} from '../receipts/packet.js';
import {readBundle} from '../receipts/bundle.js';
import {daybook} from '../release/service.js';
import {exportEdition} from '../release/export.js';
import {exportExternal,verifyExternal} from '../release/deliver.js';
import {plainExternal} from '../release/text.js';
import {cityBatches,lateWillow,D1,D2,SEAL1} from './partner-data.js';

const base = await mkdtemp(join(tmpdir(),'retail-partner-'));
const directory = join(base,'data');
const definition = loadDefinition(JSON.parse(await readFile(new URL('./partner.json',import.meta.url))));
const region = day => ({kind:'region',id:'city',day});
const policy = {audience:'partner',minContributors:5};
const service = daybook(directory,definition);

async function packaged(input) {
  const body = packetText(input);
  const name = input.batch+'.ndjson';
  const file = join(base,name);
  await writeFile(file,body);
  const copied = await decodePacket(file);
  assert.deepEqual(copied,input);
  return {name,bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex')};
}

async function scenario() {
  const ways = await Promise.all(cityBatches().map(packaged));
  const inbox = join(base,'inbox.json');
  await writeFile(inbox,JSON.stringify({format:'retail-inbox-1',packets:ways}));
  const received = await service.ingestBundle(await readBundle(inbox));
  assert.equal(received.receipts.length,20);
  const internalFirst = await service.publish(region(D1));
  await service.publish(region(D2));
  assert.equal(internalFirst.report.campaigns[0].delivered,8);
  assert.equal(internalFirst.report.trade.gross,7800);

  const first = await service.releaseExternal(region(D1),policy);
  assert.equal(first.reused,false);
  assert.equal(first.number,1);
  assert.equal(first.view.totals.trade.gross,7800);
  assert.equal(first.view.campaigns[0].delivered,6);
  assert.deepEqual(first.view.campaigns[0].scope,{included:['pine'],protected:['willow']});
  assert.deepEqual(first.view.stores[1].campaigns[0],
    {campaign:'winter',state:'protected',reason:'BELOW_THRESHOLD'});
  assert.equal(first.view.comparison.reason,'NO_PRIOR');
  assert.ok(!JSON.stringify(first).includes('"delivered":2'));
  assert.ok(!JSON.stringify(first).includes('"sales":800'));
  assert.equal((await service.releaseExternal(region(D1),policy)).reused,true);

  const secondDay = await service.releaseExternal(region(D2),policy);
  assert.equal(secondDay.view.comparison.status,'available');
  assert.equal(secondDay.view.comparison.blocks.footfall.change.entries,8);
  assert.equal(secondDay.view.comparison.campaigns[0].status,'available');

  await assert.rejects(service.releaseExternal(region(D1),{audience:'partner',minContributors:2}),
    {code:'PROTECTION_CONFLICT'});

  await service.ingest(lateWillow());
  await assert.rejects(service.releaseExternal(region(D1),policy),{code:'STALE_BASE'});
  const internalRepublish = await service.publish(region(D1));
  assert.equal(internalRepublish.number,2);
  assert.equal(internalRepublish.report.campaigns[0].delivered,12);
  const crossed = await service.releaseExternal(region(D1),policy);
  assert.equal(crossed.number,2);
  assert.equal(crossed.view.campaigns[0].delivered,12);
  assert.equal(crossed.view.campaigns[0].sales,4400);
  assert.deepEqual(crossed.view.campaigns[0].scope.included,['pine','willow']);
  assert.deepEqual(crossed.protection.transitions,
    [{store:'willow',campaign:'winter',from:'protected',to:'published'}]);
  assert.equal(crossed.protection.joint.result,'passed');

  const reread = await service.readExternal(first.id);
  assert.equal(reread.view.stores[1].campaigns[0].state,'protected');
  assert.equal(reread.view.campaigns[0].delivered,6);

  const secondDayV2 = await service.releaseExternal(region(D2),policy);
  assert.equal(secondDayV2.number,2);
  assert.equal(secondDayV2.view.comparison.campaigns[0].status,'withheld');
  assert.equal(secondDayV2.view.comparison.campaigns[0].reason,'SCOPE_CHANGED');
  assert.equal(secondDayV2.view.comparison.blocks.footfall.status,'available');

  const audit = await service.auditExternal(crossed.id);
  assert.equal(audit.ok,true);
  assert.equal(audit.checked,2);
  const history = await service.externalHistory(region(D1),'partner');
  assert.deepEqual(history.editions.map(row => row.number),[2,1]);
  const diff = await service.compareExternal(first.id,crossed.id);
  assert.deepEqual(diff.transitions,[{store:'willow',campaign:'winter',from:'protected',to:'published'}]);
  assert.equal(diff.campaigns[0].scopeChanged,true);
  assert.equal(diff.campaigns[0].changes,null);

  const series = await service.externalSeries(region(D1),SEAL1,'partner');
  assert.deepEqual(series.missing,[SEAL1]);
  assert.equal(series.complete,false);
  assert.equal(series.series[0].status,'published');
  assert.equal(series.series[2].status,'unpublished');
  assert.equal(series.changes[0].campaigns[0].status,'withheld');
  assert.equal(series.observed.net,9800);

  const out = await exportExternal(reread,join(base,'partner-pack'));
  const cells = await readFile(join(out.directory,'cells.csv'),'utf8');
  assert.match(cells,/"willow","winter","保护隐去"/);
  assert.ok(!cells.includes('800'));
  const campaigns = await readFile(join(out.directory,'campaigns.csv'),'utf8');
  assert.match(campaigns,/"winter","发布","pine","willow"/);
  assert.ok(campaigns.includes('3600') && !campaigns.includes('4400'));
  const statement = await readFile(join(out.directory,'statement.txt'),'utf8');
  assert.match(statement,/保护隐去/);
  assert.match(statement,/缺报/);
  const basis = JSON.parse(await readFile(join(out.directory,'basis.json'),'utf8'));
  assert.equal(basis.basedOn.edition,internalFirst.id);
  assert.deepEqual(basis.protectedCells,[{store:'willow',campaign:'winter'}]);
  assert.equal((await verifyExternal(out.directory,reread)).verified,true);
  assert.match(plainExternal(reread),/保护隐去/);

  const crossedPack = await exportExternal(await service.readExternal(crossed.id),join(base,'partner-pack'));
  const crossedCells = await readFile(join(crossedPack.directory,'cells.csv'),'utf8');
  assert.match(crossedCells,/"willow","winter","发布","2026-12-06",6,1,1,1,800/);

  const internalOut = await exportEdition(internalRepublish,join(base,'internal-pack'));
  const internalCampaigns = await readFile(join(internalOut.directory,'campaigns.csv'),'utf8');
  assert.match(internalCampaigns,/"winter","2026-12-06","closed",12,3,3,2,4400/);

  await assert.rejects(service.read(first.id),{code:'UNKNOWN_EDITION'});
  await assert.rejects(service.readExternal(internalFirst.id),{code:'UNKNOWN_EDITION'});

  console.log('低于门槛：willow 触达 2 人分组隐去，片区活动汇总按保护口径 6（内部实际 8），总量仍为实际 7800。');
  console.log('门槛下调但人数未变被拒绝；补报 4 人后触达 6 人跨门槛，对外第 2 版发布，旧版仍可重读。');
  console.log('跨期对照在口径变化时保留不可用原因；缺报与保护隐去分别标注；导出包含说明与版本依据并通过复验。');
}

try {
  await scenario();
} finally {
  await rm(base,{recursive:true,force:true});
}
