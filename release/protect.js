import {fingerprint,keys,label,number,requireThat} from '../receipts/contract.js';
import {latestEligibleDay} from '../daybook/attribution.js';
import {rate} from '../daybook/visitors.js';

const CELL_METRICS = ['delivered','opened','claimed','redeemed','sales'];
const FOOTFALL_FIELDS = ['passers','entries','buckets','entryRate'];
const TRADE_FIELDS = ['gross','refunds','net','receipts','refundReceipts'];
const PROTECTED = 'protected';
const PUBLISHED = 'published';

export function loadPolicy(spec) {
  keys(spec,['audience','minContributors','measure'],'保护策略');
  const audience = label(spec.audience,'受众');
  const minContributors = number(spec.minContributors,2,50,'保护门槛人数');
  const measure = spec.measure ?? 'delivered';
  requireThat(measure==='delivered','INPUT','保护人数口径暂仅支持触达有效人数');
  const normalized = {audience,measure,minContributors};
  return {audience,minContributors,measure,normalized,hash:fingerprint(normalized)};
}

function pick(source,fields) {
  return Object.fromEntries(fields.map(field => [field,source[field]]));
}

function statementFor(policy) {
  return '本资料按保护口径发布：活动触达有效人数低于 '+policy.minContributors+' 人的门店×活动分组，'+
    '其活动明细标记"保护隐去"不予列出；活动汇总仅合计达到门槛的分组，纳入范围以各活动范围列为准。'+
    '门店与片区的客流、交易为全部已报齐门店的实际核对值。'+
    '"缺报"表示该范围尚未发布正式资料，与"保护隐去"不同。';
}

function rowFor(report,policy,guard) {
  const campaigns = report.campaigns.map(item => {
    const metrics = pick(item,CELL_METRICS);
    const hash = fingerprint(metrics);
    if (item.delivered>0 && item.delivered<policy.minContributors) {
      guard.push({store:report.store,campaign:item.campaign,state:PROTECTED,hash});
      return {campaign:item.campaign,state:PROTECTED,reason:'BELOW_THRESHOLD'};
    }
    guard.push({store:report.store,campaign:item.campaign,state:PUBLISHED,hash});
    return {campaign:item.campaign,through:item.through,state:PUBLISHED,...metrics,
      openRate:item.openRate,claimRate:item.claimRate,redemptionRate:item.redemptionRate};
  });
  return {store:report.store,footfall:pick(report.footfall,FOOTFALL_FIELDS),
    trade:pick(report.trade,TRADE_FIELDS),
    ratios:{ticketsPerVisit:report.ratios.ticketsPerVisit},campaigns};
}

function sumRows(rows,block,fields) {
  const total = Object.fromEntries(fields.map(field => [field,0]));
  for (const row of rows) for (const field of fields) total[field]+=row[block][field];
  return total;
}

function aggregatesFor(rows,definition,day) {
  const output = [];
  for (const campaign of definition.campaigns.values()) {
    if (day<campaign.first || day>campaign.last) continue;
    const included = [];
    const hidden = [];
    for (const row of rows) {
      const cell = row.campaigns.find(item => item.campaign===campaign.id);
      if (!cell) continue;
      (cell.state===PUBLISHED ? included : hidden).push(row.store);
    }
    included.sort();
    hidden.sort();
    const scope = {included,protected:hidden};
    const through = latestEligibleDay(campaign,day);
    if (!included.length && hidden.length) {
      output.push({campaign:campaign.id,through,state:PROTECTED,reason:'BELOW_THRESHOLD',scope});
      continue;
    }
    const sums = Object.fromEntries(CELL_METRICS.map(metric => [metric,0]));
    for (const row of rows) {
      if (!included.includes(row.store)) continue;
      const cell = row.campaigns.find(item => item.campaign===campaign.id);
      for (const metric of CELL_METRICS) sums[metric]+=cell[metric];
    }
    output.push({campaign:campaign.id,through,state:PUBLISHED,scope,...sums,
      openRate:rate(sums.opened,sums.delivered),claimRate:rate(sums.claimed,sums.opened),
      redemptionRate:rate(sums.redeemed,sums.claimed)});
  }
  return output;
}

function deltaMap(current,base,fields) {
  return Object.fromEntries(fields.map(field =>
    [field,current[field]===null || base[field]===null ? null : current[field]-base[field]]));
}

function comparisonFor(view,previousDay) {
  if (!previousDay) return {status:'withheld',reason:'NO_PRIOR'};
  const prior = previousDay.view;
  const campaigns = [];
  const ids = [...new Set([...view.campaigns.map(item => item.campaign),
    ...prior.campaigns.map(item => item.campaign)])].sort();
  for (const id of ids) {
    const current = view.campaigns.find(item => item.campaign===id);
    const base = prior.campaigns.find(item => item.campaign===id);
    if (!current || !base) {
      campaigns.push({campaign:id,status:'withheld',reason:'ABSENT'});
      continue;
    }
    const sameScope = fingerprint(current.scope.included)===fingerprint(base.scope.included);
    if (current.state!==PUBLISHED || base.state!==PUBLISHED || !sameScope) {
      campaigns.push({campaign:id,status:'withheld',reason:'SCOPE_CHANGED'});
      continue;
    }
    campaigns.push({campaign:id,status:'available',
      change:deltaMap(current,base,[...CELL_METRICS,'redemptionRate'])});
  }
  return {status:'available',basis:previousDay.id,day:prior.day,
    base:{footfall:prior.totals.footfall,trade:prior.totals.trade,campaigns:prior.campaigns},
    blocks:{
      footfall:{status:'available',change:deltaMap(view.totals.footfall,prior.totals.footfall,FOOTFALL_FIELDS)},
      trade:{status:'available',change:deltaMap(view.totals.trade,prior.totals.trade,TRADE_FIELDS)},
    },
    campaigns};
}

export function buildView({definition,scope,reports,policy,previousDay}) {
  const cells = [];
  const rows = reports.map(report => rowFor(report,policy,cells));
  const totalsScope = {included:rows.map(row => row.store).sort(),protected:[]};
  const footfall = sumRows(rows,'footfall',['passers','entries','buckets']);
  footfall.entryRate = rate(footfall.entries,footfall.passers);
  const trade = sumRows(rows,'trade',TRADE_FIELDS);
  const campaigns = aggregatesFor(rows,definition,scope.day);
  const view = {status:'closed',day:scope.day,
    ...(scope.kind==='region' ? {region:scope.id} : {store:scope.id}),
    stores:rows,
    totals:{scope:totalsScope,footfall,trade,ratios:{ticketsPerVisit:rate(trade.receipts,footfall.entries)}},
    campaigns,comparison:null};
  view.comparison = comparisonFor(view,previousDay);
  const protection = {
    statement:statementFor(policy),threshold:policy.minContributors,measure:policy.measure,
    protectedCells:cells.filter(cell => cell.state===PROTECTED).map(({store,campaign}) => ({store,campaign})),
    scopes:{totals:totalsScope,campaigns:Object.fromEntries(campaigns.map(item => [item.campaign,item.scope]))},
  };
  return {view,protection,guard:{cells}};
}

function byCell(a,b) {
  return a.store.localeCompare(b.store) || a.campaign.localeCompare(b.campaign);
}

export function auditView(view,protection,policy) {
  const violations = [];
  const fail = (code,detail) => violations.push({code,...detail});
  const same = (a,b) => fingerprint(a)===fingerprint(b);
  for (const row of view.stores) {
    for (const cell of row.campaigns) {
      const at = {store:row.store,campaign:cell.campaign};
      if (cell.state===PROTECTED) {
        const extra = Object.keys(cell).filter(key => !['campaign','state','reason'].includes(key));
        if (extra.length) fail('PROTECTED_CELL_NOT_CLEAN',{...at,extra});
        if (cell.reason!=='BELOW_THRESHOLD') fail('PROTECTED_REASON_INVALID',at);
      } else if (cell.state===PUBLISHED) {
        if (!(cell.delivered===0 || cell.delivered>=policy.minContributors)) fail('THRESHOLD_BYPASS',at);
        if (cell.openRate!==rate(cell.opened,cell.delivered) ||
            cell.claimRate!==rate(cell.claimed,cell.opened) ||
            cell.redemptionRate!==rate(cell.redeemed,cell.claimed)) fail('CELL_RATE_MISMATCH',at);
      } else fail('CELL_STATE_INVALID',at);
    }
  }
  for (const [block,fields] of [['footfall',['passers','entries','buckets']],['trade',TRADE_FIELDS]]) {
    for (const field of fields) {
      const sum = view.stores.reduce((total,row) => total+row[block][field],0);
      if (view.totals[block][field]!==sum) fail('TOTAL_MISMATCH',{block,field});
    }
  }
  if (view.totals.footfall.entryRate!==rate(view.totals.footfall.entries,view.totals.footfall.passers)) {
    fail('TOTAL_RATE_MISMATCH',{block:'footfall'});
  }
  if (view.totals.ratios.ticketsPerVisit!==rate(view.totals.trade.receipts,view.totals.footfall.entries)) {
    fail('TOTAL_RATE_MISMATCH',{block:'ticketsPerVisit'});
  }
  const storeIds = view.stores.map(row => row.store).sort();
  if (!same(view.totals.scope.included,storeIds) || view.totals.scope.protected.length) {
    fail('TOTAL_SCOPE_INVALID',{});
  }
  for (const aggregate of view.campaigns) {
    const at = {campaign:aggregate.campaign};
    const published = [];
    const hidden = [];
    for (const row of view.stores) {
      const cell = row.campaigns.find(item => item.campaign===aggregate.campaign);
      if (!cell) continue;
      (cell.state===PUBLISHED ? published : hidden).push(row.store);
    }
    if (!same(aggregate.scope.included,published.sort()) || !same(aggregate.scope.protected,hidden.sort())) {
      fail('AGGREGATE_SCOPE_INVALID',at);
    }
    if (aggregate.state===PROTECTED) {
      if (published.length || !hidden.length) fail('AGGREGATE_STATE_INVALID',at);
      const extra = Object.keys(aggregate).filter(key => !['campaign','through','state','reason','scope'].includes(key));
      if (extra.length) fail('PROTECTED_CELL_NOT_CLEAN',{...at,extra});
      continue;
    }
    if (!published.length) fail('AGGREGATE_STATE_INVALID',at);
    const sums = Object.fromEntries(CELL_METRICS.map(metric => [metric,0]));
    for (const row of view.stores) {
      const cell = row.campaigns.find(item => item.campaign===aggregate.campaign);
      if (!cell || cell.state!==PUBLISHED) continue;
      for (const metric of CELL_METRICS) sums[metric]+=cell[metric];
    }
    for (const metric of CELL_METRICS) {
      if (aggregate[metric]!==sums[metric]) fail('AGGREGATE_SUM_MISMATCH',{...at,metric});
    }
    if (aggregate.openRate!==rate(aggregate.opened,aggregate.delivered) ||
        aggregate.claimRate!==rate(aggregate.claimed,aggregate.opened) ||
        aggregate.redemptionRate!==rate(aggregate.redeemed,aggregate.claimed)) fail('AGGREGATE_RATE_MISMATCH',at);
  }
  const comparison = view.comparison;
  if (comparison.status==='withheld') {
    if (comparison.reason!=='NO_PRIOR') fail('COMPARISON_REASON_INVALID',{});
  } else {
    for (const [block,fields] of [['footfall',FOOTFALL_FIELDS],['trade',TRADE_FIELDS]]) {
      for (const field of fields) {
        const current = view.totals[block][field];
        const base = comparison.base[block][field];
        const expect = current===null || base===null ? null : current-base;
        if (comparison.blocks[block].change[field]!==expect) fail('COMPARISON_DELTA_MISMATCH',{block,field});
      }
    }
    for (const item of comparison.campaigns) {
      const current = view.campaigns.find(row => row.campaign===item.campaign);
      const base = comparison.base.campaigns.find(row => row.campaign===item.campaign);
      const comparable = current && base && current.state===PUBLISHED && base.state===PUBLISHED &&
        same(current.scope.included,base.scope.included);
      if (item.status==='available') {
        if (!comparable) {
          fail('COMPARISON_SCOPE_LEAK',{campaign:item.campaign});
        } else {
          for (const field of [...CELL_METRICS,'redemptionRate']) {
            const expect = current[field]===null || base[field]===null ? null : current[field]-base[field];
            if (item.change[field]!==expect) fail('COMPARISON_DELTA_MISMATCH',{campaign:item.campaign,field});
          }
        }
      } else if (item.reason==='SCOPE_CHANGED' && comparable) {
        fail('COMPARISON_WITHHELD_ACTIVE',{campaign:item.campaign});
      }
    }
  }
  const hidden = [];
  for (const row of view.stores) {
    for (const cell of row.campaigns) {
      if (cell.state===PROTECTED) hidden.push({store:row.store,campaign:cell.campaign});
    }
  }
  if (!same(hidden.sort(byCell),[...protection.protectedCells].sort(byCell))) fail('PROTECTION_LIST_MISMATCH',{});
  if (!same(protection.scopes.totals,view.totals.scope)) fail('PROTECTION_SCOPE_MISMATCH',{});
  for (const aggregate of view.campaigns) {
    if (!same(protection.scopes.campaigns[aggregate.campaign],aggregate.scope)) {
      fail('PROTECTION_SCOPE_MISMATCH',{campaign:aggregate.campaign});
    }
  }
  if (typeof protection.statement!=='string' || !protection.statement.includes('保护隐去') ||
      !protection.statement.includes('缺报')) fail('STATEMENT_INVALID',{});
  return violations;
}

export function jointChain(chain,guard) {
  const violations = [];
  const candidate = new Map(guard.cells.map(cell => [cell.store+'/'+cell.campaign,cell]));
  for (const prior of chain) {
    const audit = auditView(prior.view,prior.protection,prior.policy);
    if (audit.length) violations.push({code:'CHAIN_INTEGRITY',edition:prior.id,detail:audit});
    for (const cell of prior.guard.cells.filter(item => item.state===PROTECTED)) {
      const now = candidate.get(cell.store+'/'+cell.campaign);
      if (now && now.state===PUBLISHED && now.hash===cell.hash) {
        violations.push({code:'PROTECTION_CONFLICT',edition:prior.id,store:cell.store,campaign:cell.campaign});
      }
    }
  }
  const transitions = [];
  const latest = chain.at(-1);
  if (latest) {
    const before = new Map(latest.guard.cells.map(cell => [cell.store+'/'+cell.campaign,cell]));
    for (const [key,cell] of candidate) {
      const prior = before.get(key);
      const from = prior?.state ?? 'absent';
      if (from!==cell.state) {
        const [store,campaign] = key.split('/');
        transitions.push({store,campaign,from,to:cell.state});
      }
    }
  }
  return {violations,transitions};
}
