import {adjacent,date,fingerprint,label,requireThat} from '../receipts/contract.js';
import {regionView,storeView} from '../daybook/daily.js';
import {rate} from '../daybook/visitors.js';
import {auditView,buildView,jointChain,loadPolicy} from './protect.js';

export function externalKey(audience,scope) {
  return [audience,scope.kind,scope.id,scope.day].join('/');
}

export function artifact(record) {
  const {guard,...rest} = record;
  return rest;
}

export function findExternal(saved,id) {
  requireThat(typeof id==='string' && /^[0-9a-f]{64}$/.test(id),'INPUT','对外版本编号无效');
  const record = saved.external.editions[id];
  requireThat(record,'UNKNOWN_EDITION','没有该版对外日报');
  return record;
}

function chainTo(saved,record) {
  const chain = [];
  const seen = new Set();
  let cursor = record;
  while (cursor) {
    requireThat(!seen.has(cursor.id),'ARCHIVE_INTEGRITY','对外历史形成环');
    seen.add(cursor.id);
    chain.unshift(cursor);
    const previous = cursor.previous;
    cursor = previous ? saved.external.editions[previous] : null;
    requireThat(!previous || cursor,'ARCHIVE_INTEGRITY','对外历史记录脱落');
  }
  return chain;
}

export function releaseExternal(definition,saved,scope,policySpec) {
  const policy = loadPolicy(policySpec);
  const internalId = saved.latest[[scope.kind,scope.id,scope.day].join('/')];
  requireThat(internalId,'NO_BASE','请先发布内部经营日报，再对外发布');
  const internal = saved.editions[internalId];
  requireThat(internal,'ARCHIVE_INTEGRITY','内部日报指针失效');
  const current = scope.kind==='store' ? storeView(definition,saved.registry,scope.id,scope.day) :
    regionView(definition,saved.registry,scope.id,scope.day);
  requireThat(internal.proof===fingerprint({scope,policy:definition.hash,report:current}),
    'STALE_BASE','来源已有补报，请先重新发布内部日报再对外发布');
  const storeIds = scope.kind==='store' ? [scope.id] :
    [...definition.stores.values()].filter(store => store.region===scope.id).map(store => store.id).sort();
  const reports = storeIds.map(id => storeView(definition,saved.registry,id,scope.day));
  const key = externalKey(policy.audience,scope);
  const previousId = saved.external.latest[key];
  const previous = previousId ? findExternal(saved,previousId) : null;
  const priorDayId = saved.external.latest[externalKey(policy.audience,{...scope,day:adjacent(scope.day,-1)})];
  const priorDay = priorDayId ? findExternal(saved,priorDayId) : null;
  const built = buildView({definition,scope,reports,policy,
    previousDay:priorDay ? {id:priorDay.id,view:priorDay.view} : null});
  const chain = previous ? chainTo(saved,previous) : [];
  const joint = jointChain(chain,built.guard);
  requireThat(!joint.violations.length,'PROTECTION_CONFLICT',
    '当前版与已提供给同一受众的前版不能共同满足保护约定',joint.violations);
  const protection = {...built.protection,transitions:joint.transitions,
    joint:{previous:previous?.id ?? null,checked:chain.length,result:'passed'}};
  const audit = auditView(built.view,protection,policy);
  requireThat(!audit.length,'PROTECTION_AUDIT','对外视图未通过同版并列检查',audit);
  const viewProof = fingerprint({audience:policy.audience,scope,policy:policy.normalized,
    basedOn:internalId,view:built.view});
  if (previous?.viewProof===viewProof) return {state:saved,result:{...artifact(previous),reused:true}};
  const number = (previous?.number ?? 0)+1;
  const proof = fingerprint({viewProof,protection});
  const edition = {id:fingerprint({proof,number,previous:previous?.id ?? null}),number,viewProof,proof,
    audience:policy.audience,scope,previous:previous?.id ?? null,
    basedOn:{edition:internalId,number:internal.number,proof:internal.proof},
    policy:{audience:policy.audience,minContributors:policy.minContributors,measure:policy.measure,hash:policy.hash},
    registrySequence:saved.registry.sequence,view:built.view,protection,guard:built.guard};
  const external = {editions:{...saved.external.editions,[edition.id]:edition},
    latest:{...saved.external.latest,[key]:edition.id}};
  return {state:{...saved,external},result:{...artifact(edition),reused:false}};
}

export function auditExternal(saved,id) {
  const record = findExternal(saved,id);
  const chain = chainTo(saved,record);
  const violations = [];
  for (let i=0;i<chain.length;i++) {
    for (const item of auditView(chain[i].view,chain[i].protection,chain[i].policy)) {
      violations.push({edition:chain[i].id,...item});
    }
    for (const item of jointChain(chain.slice(0,i),chain[i].guard).violations) {
      violations.push({edition:chain[i].id,...item});
    }
  }
  return {id,audience:record.audience,scope:record.scope,ok:!violations.length,violations,
    checked:chain.length};
}

function metricChanges(before,after,fields) {
  const result = [];
  for (const field of fields) {
    const oldValue = before?.[field] ?? null;
    const newValue = after?.[field] ?? null;
    if (fingerprint(oldValue)!==fingerprint(newValue)) {
      result.push({metric:field,before:oldValue,after:newValue,
        delta:oldValue===null || newValue===null ? null : newValue-oldValue});
    }
  }
  return result;
}

export function compareExternal(saved,older,newer) {
  const oldRecord = findExternal(saved,older);
  const newRecord = findExternal(saved,newer);
  requireThat(oldRecord.audience===newRecord.audience &&
    fingerprint(oldRecord.scope)===fingerprint(newRecord.scope) && oldRecord.number<=newRecord.number,
    'COMPARISON_SCOPE','请按先后比较同一受众同一范围的对外日报');
  const before = new Map(oldRecord.guard.cells.map(cell => [cell.store+'/'+cell.campaign,cell]));
  const after = new Map(newRecord.guard.cells.map(cell => [cell.store+'/'+cell.campaign,cell]));
  const transitions = [];
  for (const [key,cell] of after) {
    const from = before.get(key)?.state ?? 'absent';
    if (from!==cell.state) {
      const [store,campaign] = key.split('/');
      transitions.push({store,campaign,from,to:cell.state});
    }
  }
  const campaigns = [];
  const ids = [...new Set([...oldRecord.view.campaigns.map(item => item.campaign),
    ...newRecord.view.campaigns.map(item => item.campaign)])].sort();
  for (const id of ids) {
    const old = oldRecord.view.campaigns.find(item => item.campaign===id);
    const current = newRecord.view.campaigns.find(item => item.campaign===id);
    const scopeChanged = !old || !current ||
      fingerprint(old.scope.included)!==fingerprint(current.scope.included);
    const both = old && current && old.state==='published' && current.state==='published';
    campaigns.push({campaign:id,before:old?.state ?? 'absent',after:current?.state ?? 'absent',
      scopeChanged,
      changes:both && !scopeChanged ?
        metricChanges(old,current,['delivered','opened','claimed','redeemed','sales','redemptionRate']) : null});
  }
  return {audience:oldRecord.audience,scope:oldRecord.scope,from:oldRecord.id,to:newRecord.id,
    transitions,
    totals:{
      footfall:metricChanges(oldRecord.view.totals.footfall,newRecord.view.totals.footfall,
        ['passers','entries','buckets','entryRate']),
      trade:metricChanges(oldRecord.view.totals.trade,newRecord.view.totals.trade,
        ['gross','refunds','net','receipts','refundReceipts']),
    },
    campaigns};
}

export function externalHistory(saved,scope,audience) {
  label(audience,'受众');
  const id = saved.external.latest[externalKey(audience,scope)] ?? null;
  const chain = id ? chainTo(saved,findExternal(saved,id)) : [];
  return {audience,scope,latest:id,
    editions:chain.map(record => ({id:record.id,number:record.number,previous:record.previous,
      basedOn:record.basedOn,policy:record.policy.hash,registrySequence:record.registrySequence})).reverse()};
}

function dates(first,last) {
  date(first);
  date(last);
  requireThat(first<=last,'INPUT','开始日不能晚于结束日');
  const result = [];
  for (let day=first;day<=last;day=adjacent(day,1)) {
    requireThat(result.length<31,'INPUT','经营日序列最多为三十一日');
    result.push(day);
  }
  return result;
}

function sample(record) {
  const {view} = record;
  return {
    status:'published',edition:record.id,number:record.number,
    passers:view.totals.footfall.passers,entries:view.totals.footfall.entries,
    entryRate:view.totals.footfall.entryRate,
    sales:view.totals.trade.gross,refunds:view.totals.trade.refunds,net:view.totals.trade.net,
    tickets:view.totals.trade.receipts,ticketsPerVisit:view.totals.ratios.ticketsPerVisit,
    campaigns:view.campaigns.map(item => item.state==='published' ?
      {campaign:item.campaign,state:'published',delivered:item.delivered,redeemed:item.redeemed,
        sales:item.sales,included:item.scope.included} :
      {campaign:item.campaign,state:'protected'}),
  };
}

function periodChanges(samples) {
  const result = [];
  let previous = null;
  for (const item of samples) {
    if (item.status!=='published') {
      previous = null;
      continue;
    }
    if (previous) {
      const campaigns = [];
      const ids = [...new Set([...previous.campaigns.map(row => row.campaign),
        ...item.campaigns.map(row => row.campaign)])].sort();
      for (const id of ids) {
        const before = previous.campaigns.find(row => row.campaign===id);
        const current = item.campaigns.find(row => row.campaign===id);
        const comparable = before && current && before.state==='published' && current.state==='published' &&
          fingerprint(before.included)===fingerprint(current.included);
        if (!comparable) {
          campaigns.push({campaign:id,status:'withheld',reason:!before || !current ? 'ABSENT' : 'SCOPE_CHANGED'});
        } else {
          campaigns.push({campaign:id,status:'available',delivered:current.delivered-before.delivered,
            redeemed:current.redeemed-before.redeemed,sales:current.sales-before.sales});
        }
      }
      result.push({from:previous.day,to:item.day,net:item.net-previous.net,
        entries:item.entries-previous.entries,
        entryRate:item.entryRate===null || previous.entryRate===null ? null : item.entryRate-previous.entryRate,
        campaigns});
    }
    previous = item;
  }
  return result;
}

function periodCampaigns(samples) {
  const groups = new Map();
  for (const item of samples) {
    if (item.status!=='published') continue;
    for (const record of item.campaigns) {
      const row = groups.get(record.campaign) ??
        {campaign:record.campaign,publishedDays:0,delivered:0,redeemed:0,sales:0,scopes:new Set()};
      row.publishedDays++;
      if (record.state==='published') {
        row.delivered += record.delivered;
        row.redeemed += record.redeemed;
        row.sales += record.sales;
        row.scopes.add(record.included.join(' '));
      }
      groups.set(record.campaign,row);
    }
  }
  return [...groups.values()].map(row => ({campaign:row.campaign,publishedDays:row.publishedDays,
    delivered:row.delivered,redeemed:row.redeemed,sales:row.sales,consistentScope:row.scopes.size<=1}))
    .sort((a,b) => a.campaign.localeCompare(b.campaign));
}

export function externalSeries(saved,scope,last,audience) {
  label(audience,'受众');
  const window = dates(scope.day,last);
  const samples = window.map(day => {
    const id = saved.external.latest[externalKey(audience,{...scope,day})];
    if (!id) return {day,status:'unpublished'};
    return {day,...sample(findExternal(saved,id))};
  });
  const missing = samples.filter(item => item.status==='unpublished').map(item => item.day);
  const observed = {passers:0,entries:0,sales:0,refunds:0,net:0,tickets:0};
  for (const item of samples) {
    if (item.status!=='published') continue;
    for (const key of Object.keys(observed)) observed[key] += item[key];
  }
  const subtotal = {...observed,entryRate:rate(observed.entries,observed.passers),
    ticketsPerVisit:rate(observed.tickets,observed.entries)};
  return {audience,kind:scope.kind,id:scope.id,first:scope.day,last,missing,
    complete:missing.length===0,publishedDays:samples.length-missing.length,
    series:samples,observed:subtotal,total:missing.length ? null : subtotal,
    changes:periodChanges(samples),campaigns:periodCampaigns(samples)};
}
