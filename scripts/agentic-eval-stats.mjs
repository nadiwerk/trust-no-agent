export function wilsonInterval(successes, trials, z = 1.96) {
  if (!Number.isInteger(trials) || trials <= 0) return { low: 0, high: 1 };
  const p = successes / trials;
  const denominator = 1 + (z * z) / trials;
  const centre = (p + (z * z) / (2 * trials)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

export function detectionFloor(trials, options = {}) {
  const alpha = options.alpha ?? 0.05;
  const power = options.power ?? 0.8;
  const baseline = options.baseline ?? 0.5;
  const zAlpha = 1.959963984540054;
  const zPower = 0.8416212335729143;
  const delta = (zAlpha + zPower) * Math.sqrt((2 * baseline * (1 - baseline)) / trials);
  return {
    trials,
    baseline,
    alpha,
    power,
    delta: Math.min(1, delta),
  };
}

export function clusterInterval(results, z = 1.96) {
  const clusters = new Map();
  for (const result of results) {
    const key = result.cluster ?? result.id;
    if (!clusters.has(key)) clusters.set(key, []);
    clusters.get(key).push(result.pass ? 1 : 0);
  }
  const trials = results.length;
  if (trials === 0) return { low: 0, high: 1, method: 'cluster' };
  if (clusters.size < 2) {
    const passes = results.filter((result) => result.pass).length;
    return { ...wilsonInterval(passes, trials, z), method: 'wilson-fallback' };
  }
  const p = results.filter((result) => result.pass).length / trials;
  let variance = 0;
  for (const outcomes of clusters.values()) {
    const influence = outcomes.reduce((sum, outcome) => sum + (outcome - p), 0);
    variance += influence * influence;
  }
  variance /= trials * trials;
  if (variance === 0) {
    const passes = results.filter((result) => result.pass).length;
    return { ...wilsonInterval(passes, trials, z), method: 'wilson-fallback' };
  }
  const margin = z * Math.sqrt(variance);
  return { low: Math.max(0, p - margin), high: Math.min(1, p + margin), method: 'cluster' };
}

function metrics(rows, passes) {
  const score = (key) => {
    const measured = rows.filter(row => typeof row[key] === 'boolean');
    return [measured.filter(row => row[key]).length, measured.length];
  };
  return { outcome: score('outcomePass'), process: score('processPass'), combined: [passes, rows.length] };
}

export function formatMetrics(summary) {
  return Object.entries(summary.metrics).map(([name, [passed, total]]) =>
    `${name}: ${total ? `${passed}/${total}` : 'n/a'}`).join(' | ');
}

export function aggregate(results) {
  const byId = new Map();
  for (const result of results) {
    if (!byId.has(result.id)) byId.set(result.id, []);
    byId.get(result.id).push(result);
  }
  const cases = {};
  for (const [id, runs] of byId) {
    const passes = runs.filter((r) => r.pass).length;
    const totalDurationMs = runs.reduce((sum, r) => sum + (r.durationMs ?? 0), 0);
    cases[id] = {
      metrics: metrics(runs, passes),
      runs: runs.length,
      passes,
      passAtK: runs.some((r) => r.pass),
      passHatK: runs.every((r) => r.pass),
      interval: wilsonInterval(passes, runs.length),
      detectionFloor: detectionFloor(runs.length),
      totalDurationMs,
      avgDurationMs: totalDurationMs / runs.length,
      costPerPassMs: passes > 0 ? totalDurationMs / passes : null,
    };
  }
  const ids = Object.keys(cases);
  const passes = results.filter((r) => r.pass).length;
  const totalDurationMs = results.reduce((sum, r) => sum + (r.durationMs ?? 0), 0);
  return {
    cases,
    overall: {
      metrics: metrics(results, passes),
      passAtK: ids.length > 0 && ids.every((id) => cases[id].passAtK),
      passHatK: ids.length > 0 && ids.every((id) => cases[id].passHatK),
      cases: ids.length,
      runs: results.length,
      passes,
      interval: wilsonInterval(passes, results.length),
      clusterInterval: clusterInterval(results),
      detectionFloor: detectionFloor(results.length),
      totalDurationMs,
      avgDurationMs: results.length > 0 ? totalDurationMs / results.length : 0,
      costPerPassMs: passes > 0 ? totalDurationMs / passes : null,
    },
  };
}
