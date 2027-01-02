function fullyPriced(record) {
  return Boolean(record.cost) && record.cost.control.known === record.cost.control.runs
    && record.cost.treatment.known === record.cost.treatment.runs;
}

export function classifyEvidence(valid, { declaredModels = null, strongModels = null } = {}) {
  const warnings = [];
  const unattributed = valid.filter((record) => !record.historical && !record.model);
  if (unattributed.length > 0) {
    warnings.push(`model gap: ${unattributed.length} current record(s) carry no model label; pass --model when recording`);
  }
  if (declaredModels && strongModels.size === 0) {
    warnings.push('strong-tier gap: models.json declares no strong-tier model');
  } else if (declaredModels) {
    const strong = valid.filter((record) => record.model && strongModels.has(record.model));
    if (strong.length === 0) warnings.push('strong-tier gap: no current record runs on a strong-tier model');
  }

  const liftClaims = valid.filter((record) => record.verdict === 'treatment-better').map((record) => {
    const labeled = Boolean(record.model), priced = fullyPriced(record), historical = Boolean(record.historical);
    return { skill: record.skill, date: record.date, labeled, priced, efficiencyClaim: labeled && priced, historical };
  });
  for (const claim of liftClaims) {
    if (!claim.historical && !claim.priced) {
      warnings.push(`cost gap: ${claim.skill} ${claim.date} claims a lift without token cost for every run`);
    }
  }
  const evidence = {
    labeled: valid.filter((record) => record.model).length,
    fullyPriced: valid.filter(fullyPriced).length,
    historical: valid.filter((record) => record.historical).length,
    liftClaims,
  };
  return { warnings, evidence };
}

export function formatEvidence(evidence) {
  const { labeled, fullyPriced, historical, liftClaims: claims } = evidence;
  return `EVIDENCE: ${labeled} labeled, ${fullyPriced} fully priced, ${historical} historical record(s), ${claims.filter((claim) => claim.historical).length} historical lift claim(s), ${claims.filter((claim) => !claim.historical && !claim.efficiencyClaim).length} active lift claim(s) without attribution or price - quality direction only`;
}
