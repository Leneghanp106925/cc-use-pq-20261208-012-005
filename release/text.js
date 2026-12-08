function percent(units) {
  return units===null || units===undefined ? '未定' : (units/100).toFixed(2)+'%';
}

function money(cents) {
  return cents===null || cents===undefined ? '未定' : (cents/100).toFixed(2)+' 元';
}

export function plainReport(edition) {
  const {scope,report} = edition;
  const lines = [
    scope.day+' · '+scope.id+' · 营业日报第 '+edition.number+' 版',
    '当前版 '+edition.id,
    '上次版 '+(edition.previous ?? '首次发布'),
    '',
    '途经 '+(report.footfall?.passers ?? '未定')+'；入店 '+(report.footfall?.entries ?? '未定')+
      '；入店率 '+percent(report.footfall?.entryRate),
    '销售 '+money(report.trade?.gross)+'；退款 '+money(report.trade?.refunds)+'；实收净额 '+money(report.trade?.net),
    '订单笔数 '+(report.trade?.receipts ?? '未定')+'；每百次入店的订单数 '+percent(report.ratios.ticketsPerVisit),
  ];
  if (report.comparison) lines.push('客流对比：'+report.comparison.explanation);
  if (report.readyStores!==undefined) lines.push('已报齐门店 '+report.readyStores+'/'+report.totalStores);
  for (const item of report.campaigns) {
    lines.push(item.campaign+' · 送达 '+item.delivered+'，打开 '+item.opened+'，领券 '+item.claimed+
      '，核销 '+item.redeemed+'；核销率 '+percent(item.redemptionRate)+'；对应销售 '+money(item.sales));
  }
  for (const item of report.alerts ?? []) lines.push('提示 '+item.explanation);
  return lines.join('\n')+'\n';
}

export function plainExternal(artifact) {
  const {scope,view} = artifact;
  const lines = [
    scope.day+' · '+scope.id+' · 对外日报第 '+artifact.number+' 版（受众 '+artifact.audience+'）',
    '基于内部第 '+artifact.basedOn.number+' 版 · 当前版 '+artifact.id,
    '上次版 '+(artifact.previous ?? '首次发布'),
    '',
    '途经 '+view.totals.footfall.passers+'；入店 '+view.totals.footfall.entries+
      '；入店率 '+percent(view.totals.footfall.entryRate),
    '销售 '+money(view.totals.trade.gross)+'；退款 '+money(view.totals.trade.refunds)+
      '；实收净额 '+money(view.totals.trade.net),
    '订单笔数 '+view.totals.trade.receipts+'；每百次入店的订单数 '+percent(view.totals.ratios.ticketsPerVisit),
  ];
  for (const item of view.campaigns) {
    lines.push(item.state==='protected' ?
      item.campaign+' · 保护隐去（触达有效人数未达 '+artifact.policy.minContributors+' 人的分组不列出）' :
      item.campaign+' · 送达 '+item.delivered+'，核销 '+item.redeemed+'；对应销售 '+money(item.sales)+
        '（纳入 '+(item.scope.included.join('、') || '无')+'）');
  }
  if (view.comparison.status==='withheld') {
    lines.push('跨期对照暂不可用：'+(view.comparison.reason==='NO_PRIOR' ? '缺少前一日对外版' : '前后口径不一致'));
  }
  lines.push(artifact.protection.statement);
  return lines.join('\n')+'\n';
}
