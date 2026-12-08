import {mkdir,readFile,readdir,rm,rename,lstat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Fault,fingerprint,keys,label,number,requireThat} from '../receipts/contract.js';
import {csv} from './export.js';

export const externalKinds = ['basis.json','campaigns.csv','cells.csv','statement.txt','stores.csv','summary.csv'];
const hex = /^[0-9a-f]{64}$/;

function summaryFile(artifact) {
  const {scope,view} = artifact;
  return csv(['范围','编号','营业日','版号','受众','途经','入店','入店率基点','销售分','退款分','实收分','成交笔数','入店每万次成交','总量口径'],
    [[scope.kind,scope.id,scope.day,artifact.number,artifact.audience,
      view.totals.footfall.passers,view.totals.footfall.entries,view.totals.footfall.entryRate,
      view.totals.trade.gross,view.totals.trade.refunds,view.totals.trade.net,view.totals.trade.receipts,
      view.totals.ratios.ticketsPerVisit,'全部已报齐门店实际核对值']]);
}

function storesFile(artifact) {
  return csv(['门店','途经','入店','入店率基点','销售分','退款分','实收分','成交笔数','入店每万次成交'],
    artifact.view.stores.map(row => [row.store,row.footfall.passers,row.footfall.entries,row.footfall.entryRate,
      row.trade.gross,row.trade.refunds,row.trade.net,row.trade.receipts,row.ratios.ticketsPerVisit]));
}

function cellsFile(artifact) {
  return csv(['门店','活动','状态','查齐至','送达','打开','领券','核销','归因购买额分','打开率基点','领券率基点','核销率基点'],
    artifact.view.stores.flatMap(row => row.campaigns.map(cell => cell.state==='protected' ?
      [row.store,cell.campaign,'保护隐去','','','','','','','','',''] :
      [row.store,cell.campaign,'发布',cell.through,cell.delivered,cell.opened,cell.claimed,cell.redeemed,
        cell.sales,cell.openRate,cell.claimRate,cell.redemptionRate])));
}

function campaignsFile(artifact) {
  return csv(['活动','状态','纳入门店','保护隐去门店','查齐至','送达','打开','领券','核销','归因购买额分','核销率基点'],
    artifact.view.campaigns.map(item => item.state==='protected' ?
      [item.campaign,'保护隐去','',item.scope.protected.join(' '),item.through,'','','','','',''] :
      [item.campaign,'发布',item.scope.included.join(' '),item.scope.protected.join(' '),item.through,
        item.delivered,item.opened,item.claimed,item.redeemed,item.sales,item.redemptionRate]));
}

function statementFile(artifact) {
  const {scope,protection} = artifact;
  const lines = [
    '对外发布说明（受众 '+artifact.audience+'）',
    protection.statement,
    '本版范围：'+scope.kind+' '+scope.id+' '+scope.day+' · 对外第 '+artifact.number+' 版 · 基于内部第 '+
      artifact.basedOn.number+' 版 '+artifact.basedOn.edition,
  ];
  if (protection.protectedCells.length) {
    lines.push('保护隐去分组：'+protection.protectedCells.map(cell => cell.store+' × '+cell.campaign).join('、'));
  } else {
    lines.push('本版无保护隐去分组。');
  }
  for (const [campaign,range] of Object.entries(protection.scopes.campaigns)) {
    lines.push('活动 '+campaign+' 汇总范围：'+(range.included.length ? range.included.join('、') : '（无达标分组）')+
      (range.protected.length ? '；保护隐去：'+range.protected.join('、') : ''));
  }
  lines.push('客流与交易总量范围：'+(protection.scopes.totals.included.join('、') || '（无）')+'（全部已报齐门店）。');
  lines.push('版本依据详见 basis.json。');
  return lines.join('\n')+'\n';
}

function basisFile(artifact) {
  return JSON.stringify({
    audience:artifact.audience,scope:artifact.scope,number:artifact.number,id:artifact.id,
    previous:artifact.previous,viewProof:artifact.viewProof,proof:artifact.proof,
    basedOn:artifact.basedOn,policy:artifact.policy,
    protectedCells:artifact.protection.protectedCells,scopes:artifact.protection.scopes,
    transitions:artifact.protection.transitions,joint:artifact.protection.joint,
  },null,2)+'\n';
}

export function externalFiles(artifact) {
  return {
    'summary.csv':summaryFile(artifact),'stores.csv':storesFile(artifact),
    'cells.csv':cellsFile(artifact),'campaigns.csv':campaignsFile(artifact),
    'statement.txt':statementFile(artifact),'basis.json':basisFile(artifact),
  };
}

async function verifyExisting(target,manifest) {
  const saved = JSON.parse(await readFile(join(target,'manifest.json'),'utf8'));
  requireThat(fingerprint(saved)===fingerprint(manifest),'EXPORT_CONFLICT','同一对外日报导出目录已被改动');
  for (const record of manifest.files) {
    const info = await lstat(join(target,record.file));
    requireThat(info.isFile() && !info.isSymbolicLink(),'EXPORT_CONFLICT','导出物不是普通文件');
    const actual = await readFile(join(target,record.file),'utf8');
    requireThat(record.bytes===Buffer.byteLength(actual) && record.digest===fingerprint(actual),
      'EXPORT_CONFLICT','文件内容与交付清单不一致',{file:record.file});
  }
}

export async function exportExternal(artifact,location) {
  requireThat(artifact?.view?.status==='closed' && hex.test(artifact.id ?? ''),'EXPORT','只能导出正式对外日报');
  const path = resolve(location);
  await mkdir(path,{recursive:true});
  const target = join(path,artifact.id);
  const files = externalFiles(artifact);
  const manifest = {edition:artifact.id,editionNumber:artifact.number,audience:artifact.audience,
    scope:artifact.scope,
    files:Object.entries(files).map(([file,content]) => ({
      file,bytes:Buffer.byteLength(content),digest:fingerprint(content),
    }))};
  const temp = target+'.stage-'+randomUUID();
  try {
    await mkdir(temp);
    for (const [file,content] of Object.entries(files)) await writeFile(join(temp,file),content,'utf8');
    await writeFile(join(temp,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    try {
      await rename(temp,target);
      return {directory:target,manifest,reused:false};
    } catch (error) {
      if (!['ENOTEMPTY','EEXIST'].includes(error.code)) throw error;
      await verifyExisting(target,manifest);
      return {directory:target,manifest,reused:true};
    }
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
}

async function content(path,limit) {
  const stat = await lstat(path);
  requireThat(stat.isFile() && !stat.isSymbolicLink() && stat.size<=limit,
    'DELIVERY_INTEGRITY','交付中存在非普通文件或长度超限',{file:path});
  const raw = await readFile(path,'utf8');
  requireThat(Buffer.byteLength(raw)===stat.size,'DELIVERY_INTEGRITY','文件长度或编码无效',{file:path});
  return raw;
}

function manifestFormat(data) {
  keys(data,['edition','editionNumber','audience','scope','files'],'对外交付清单');
  requireThat(typeof data.edition==='string' && hex.test(data.edition),
    'DELIVERY_INTEGRITY','交付清单的版本编号无效');
  number(data.editionNumber,1,1000000,'对外版序号');
  label(data.audience,'受众');
  requireThat(Array.isArray(data.files) && data.files.length===externalKinds.length,
    'DELIVERY_INTEGRITY','交付文件数量不同');
  const seen = new Set();
  for (const file of data.files) {
    keys(file,['file','bytes','digest'],'交付件');
    requireThat(externalKinds.includes(file.file) && !seen.has(file.file) &&
      typeof file.digest==='string' && hex.test(file.digest),
      'DELIVERY_INTEGRITY','交付件身份重复或校验值无效');
    seen.add(file.file);
    number(file.bytes,1,5000000,'交付件长度');
  }
}

export async function verifyExternal(directory,artifact) {
  const root = resolve(directory);
  const info = await lstat(root);
  requireThat(info.isDirectory() && !info.isSymbolicLink(),'DELIVERY_INTEGRITY','交付路径不是可信本地目录');
  const manifestRaw = await content(join(root,'manifest.json'),65536);
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw);
  } catch {
    throw new Fault('DELIVERY_INTEGRITY','交付清单不是有效的 JSON');
  }
  manifestFormat(manifest);
  requireThat(artifact.view.status==='closed' && manifest.edition===artifact.id &&
    manifest.editionNumber===artifact.number && manifest.audience===artifact.audience &&
    fingerprint(manifest.scope)===fingerprint(artifact.scope),
    'DELIVERY_IDENTITY','交付目录与已公布的对外范围、日期或版次不同');
  const expected = externalFiles(artifact);
  const actual = (await readdir(root)).sort();
  const planned = ['manifest.json',...externalKinds].sort();
  requireThat(fingerprint(actual)===fingerprint(planned),'DELIVERY_INTEGRITY','交付目录存在未知文件或缺件');
  const checked = [];
  for (const entry of manifest.files) {
    const reference = expected[entry.file];
    const raw = await content(join(root,entry.file),5000000);
    const digest = fingerprint(raw);
    const bytes = Buffer.byteLength(raw);
    requireThat(entry.bytes===bytes && entry.digest===digest,
      'DELIVERY_INTEGRITY','交付件与清单不一致',{file:entry.file});
    requireThat(reference===raw,'DELIVERY_CONTENT','交付件与正式对外日报生成结果不一致',{file:entry.file});
    checked.push({file:entry.file,digest,bytes});
  }
  checked.sort((a,b) => a.file.localeCompare(b.file));
  return {edition:artifact.id,audience:artifact.audience,scope:artifact.scope,verified:true,files:checked,
    totalBytes:checked.reduce((sum,row) => sum+row.bytes,0)};
}
