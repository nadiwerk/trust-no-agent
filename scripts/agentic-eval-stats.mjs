export function wilsonInterval(successes, trials, z = 1.96) {
  if (!Number.isInteger(trials) || trials <= 0) return { low: 0, high: 1 };
  const p = successes / trials;
  const denominator = 1 + (z * z) / trials;
  const centre = (p + (z * z) / (2 * trials)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

// Acklam's inverse normal approximation. Use the smaller tail to avoid cancellation.
function normalQuantile(p) {
  const poly = (x, ...coefficients) => coefficients.reduce((a, b) => a * x + b);
  const tail = Math.min(p, 1 - p);
  if (tail < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(tail));
    const z = poly(q, -0.007784894002430293, -0.3223964580411365, -2.400758277161838,
      -2.549732539343734, 4.374664141464968, 2.938163982698783) /
      poly(q, 0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416, 1);
    return p < 0.5 ? z : -z;
  }
  const q = p - 0.5;
  const r = q * q;
  return q * poly(r, -39.69683028665376, 220.9460984245205, -275.9285104469687,
    138.357751867269, -30.66479806614716, 2.506628277459239) /
    poly(r, -54.47609879822406, 161.5858368580409, -155.6989798598866,
      66.80131188771972, -13.28068155288572, 1);
}

export function detectionFloor(trials, options = {}) {
  const alpha = options.alpha ?? 0.05;
  const power = options.power ?? 0.8;
  const baseline = options.baseline ?? 0.5;
  if (![alpha, power].every(p => Number.isFinite(p) && p > 0 && p < 1))
    throw new RangeError('alpha and power must be probabilities strictly between 0 and 1');
  const zAlpha = alpha === 0.05 ? 1.959963984540054 : -normalQuantile(alpha / 2);
  const zPower = power === 0.8 ? 0.8416212335729143 : normalQuantile(power);
  const delta = (zAlpha + zPower) * Math.sqrt((2 * baseline * (1 - baseline)) / trials);
  return {
    trials,
    baseline,
    alpha,
    power,
    delta: Math.max(0, Math.min(1, delta)),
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
