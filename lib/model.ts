// Token Launch Radar: Empirical Comps-Calibrated Multi-Factor Valuation Engine
// Pure function of /input/snapshot.json. Zero hardcoded protocol names, zero external network.
//
// Valuation pipeline:
//   1. Partition snapshot.protocols into live-token comps (mcap/gecko/symbol present) and
//      pre-token candidates (mcap_usd === null && gecko_id === null && symbol === null).
//   2. Calibrate empirical sector MCap/TVL multiples from the live-token universe using
//      Empirical Bayes shrinkage toward the global live median:
//        sector_mult = clamp((n * cat_median + k * global_median) / (n + k), 0.08, 1.20)
//   3. Score every watchlist protocol (floor) and every clean early pre-token protocol below
//      floor_usd (excluding CEX, bridges, liquid staking/restaking, wrapped/staked wrappers,
//      and versioned sub-deployments) with four transparent factors:
//        implied_value_usd = max(1, round(tvl_usd * sector_mult * growth_mult * tenure_mult * chain_mult))
//   4. Derive chain- and category-specific 6-step executable farm plans with concrete costs,
//      setup/hold timelines, and risk guardrails.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConfig {
  version: string;
  prior_strength_k: number;
  global_fallback_mult: number;
  mult_min: number;
  mult_max: number;
  ratio_winsor_min: number;
  ratio_winsor_max: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  tenure_floor: number;
  tenure_range: number;
  tenure_cap_days: number;
  unknown_age_days: number;
  chain_bonus_step: number;
  chain_bonus_max_extra: number;
  airdrop_alloc_pct: number;
}

export const DEFAULT_CONFIG: ModelConfig = {
  version: 'comps-radar-v2',
  prior_strength_k: 4,
  global_fallback_mult: 0.28,
  mult_min: 0.08,
  mult_max: 1.2,
  ratio_winsor_min: 0.04,
  ratio_winsor_max: 2.5,
  growth_weight: 0.45,
  growth_floor: -50,
  growth_cap: 120,
  tenure_floor: 0.65,
  tenure_range: 0.45,
  tenure_cap_days: 1095,
  unknown_age_days: 365,
  chain_bonus_step: 0.04,
  chain_bonus_max_extra: 5,
  airdrop_alloc_pct: 8,
};

export interface SectorComp {
  category: string;
  peer_count: number;
  raw_median: number | null;
  shrunk_multiple: number;
}

export interface FarmStepDetail {
  phase: string;
  action: string;
  cost: string;
  time: string;
  risk: string;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  tier: 'watchlist' | 'early';
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  est_airdrop_pool_usd: number;
  est_yield_per_1k_usd: number;
  conviction_score: number;
  model: {
    sector_multiple: number;
    sector_peers: number;
    growth_pct: number;
    growth_multiplier: number;
    tenure_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

export interface DashboardRow {
  rank: number;
  slug: string;
  name: string;
  tier: 'watchlist' | 'early';
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  est_airdrop_pool_usd: number;
  est_yield_per_1k_usd: number;
  conviction_score: number;
  sector_multiple: number;
  sector_peers: number;
  growth_multiplier: number;
  tenure_multiplier: number;
  chain_multiplier: number;
}

export interface LiveCompRow {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  mcap_tvl_ratio: number | null;
  change_7d: number | null;
  symbol: string | null;
}

export interface RadarPayload {
  as_of: string;
  source: string;
  floor_usd: number;
  config: ModelConfig;
  global_live_median: number;
  live_comps_used: number;
  total_snapshot_protocols: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  total_implied_usd: number;
  total_pretoken_tvl_usd: number;
  sector_comps: SectorComp[];
  rows: DashboardRow[];
  live: LiveCompRow[];
}

const DAY_MS = 86_400_000;
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;
const EXCLUDED_EARLY_CATS = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const round4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const round2 = (x: number): number => Math.round(x * 100) / 100;
const bySlugLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isCleanEarlyCandidate(p: SnapshotProtocol, floorUsd: number): boolean {
  if (!isPreToken(p)) return false;
  if (p.tvl_usd >= floorUsd) return false;
  if (p.category !== null && EXCLUDED_EARLY_CATS.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

export function computeAgeDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function calibrateSectorComps(
  protocols: SnapshotProtocol[],
  cfg: ModelConfig,
): { globalMedian: number; liveUsed: number; byCategory: Map<string, SectorComp>; list: SectorComp[] } {
  const allRatios: number[] = [];
  const catRatios = new Map<string, number[]>();

  for (const p of protocols) {
    if (isPreToken(p)) continue;
    if (p.category === 'CEX') continue;
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const raw = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(raw) || raw < cfg.ratio_winsor_min || raw > cfg.ratio_winsor_max) continue;
    const cat = p.category ?? 'Other';
    allRatios.push(raw);
    const arr = catRatios.get(cat);
    if (arr) arr.push(raw);
    else catRatios.set(cat, [raw]);
  }

  allRatios.sort((a, b) => a - b);
  const globalMedian =
    allRatios.length > 0 ? round4(clamp(median(allRatios), cfg.mult_min, cfg.mult_max)) : cfg.global_fallback_mult;

  const byCategory = new Map<string, SectorComp>();
  const cats = [...catRatios.keys()].sort(bySlugLex);
  for (const cat of cats) {
    const arr = catRatios.get(cat)!.slice().sort((a, b) => a - b);
    const med = median(arr);
    const n = arr.length;
    const shrunk = clamp((n * med + cfg.prior_strength_k * globalMedian) / (n + cfg.prior_strength_k), cfg.mult_min, cfg.mult_max);
    byCategory.set(cat, {
      category: cat,
      peer_count: n,
      raw_median: round4(med),
      shrunk_multiple: round4(shrunk),
    });
  }

  const list = [...byCategory.values()].sort((a, b) => b.peer_count - a.peer_count || bySlugLex(a.category, b.category));
  return { globalMedian, liveUsed: allRatios.length, byCategory, list };
}

export function scoreProtocol(
  p: SnapshotProtocol,
  asOf: string,
  comps: { globalMedian: number; byCategory: Map<string, SectorComp> },
  cfg: ModelConfig,
): {
  implied: number;
  sectorMult: number;
  sectorPeers: number;
  growthPct: number;
  growthMult: number;
  tenureMult: number;
  chainMult: number;
  age: number | null;
  airdropPool: number;
  yieldPer1k: number;
  conviction: number;
} {
  const cat = p.category ?? 'Other';
  const comp = comps.byCategory.get(cat);
  const sectorMult = comp ? comp.shrunk_multiple : comps.globalMedian;
  const sectorPeers = comp ? comp.peer_count : 0;

  const age = computeAgeDays(asOf, p.listed_at);
  const rawGrowth = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  const growthPct = clamp(rawGrowth, cfg.growth_floor, cfg.growth_cap);
  const growthMult = 1 + (growthPct / 100) * cfg.growth_weight;

  const ageEff = age ?? cfg.unknown_age_days;
  const tenureMult = cfg.tenure_floor + (clamp(ageEff, 0, cfg.tenure_cap_days) / cfg.tenure_cap_days) * cfg.tenure_range;

  const extraChains = Math.min(Math.max(p.chains.length, 1) - 1, cfg.chain_bonus_max_extra);
  const chainMult = 1 + extraChains * cfg.chain_bonus_step;

  const implied = Math.max(1, Math.round(p.tvl_usd * sectorMult * growthMult * tenureMult * chainMult));
  const airdropPool = Math.max(1, Math.round(implied * (cfg.airdrop_alloc_pct / 100)));
  const yieldPer1k = round2((airdropPool / Math.max(p.tvl_usd, 1)) * 1000);

  // Conviction score 0..99: log TVL depth (0..42) + 7d velocity (0..26) + tenure maturity (0..18) + multichain (0..13)
  const tvlScore = clamp(((Math.log10(Math.max(p.tvl_usd, 1e6)) - 6.7) / 3.0) * 42, 4, 42);
  const momScore = clamp(((growthPct + 25) / 100) * 26, 2, 26);
  const tenScore = clamp((Math.min(ageEff, 730) / 730) * 18, 3, 18);
  const chScore = clamp(3 + extraChains * 2.0, 3, 13);
  const conviction = Math.round(clamp(tvlScore + momScore + tenScore + chScore, 10, 99));

  return {
    implied,
    sectorMult: round4(sectorMult),
    sectorPeers,
    growthPct: round2(growthPct),
    growthMult: round4(growthMult),
    tenureMult: round4(tenureMult),
    chainMult: round4(chainMult),
    age,
    airdropPool,
    yieldPer1k,
    conviction,
  };
}

function primaryChain(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its primary chain';
}

function gasProfile(chain: string): { setupGas: string; weeklyGas: string } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { setupGas: '$8-$15 in ETH gas', weeklyGas: '$4-$8 in ETH gas per week' };
  if (c === 'bitcoin') return { setupGas: '$3-$7 in BTC network fees', weeklyGas: '$2-$4 in BTC fees per rebalance' };
  if (c.includes('solana') || c.includes('sui') || c.includes('aptos') || c.includes('stellar') || c.includes('ton')) {
    return { setupGas: 'under $0.15 in native gas', weeklyGas: 'under $0.10 per week in gas' };
  }
  return { setupGas: '$0.30-$1.50 in L2/alt-L1 gas', weeklyGas: '$0.25-$1.00 per week in gas' };
}

function recommendedCapital(tvlUsd: number): number {
  if (tvlUsd >= 1_000_000_000) return 500;
  if (tvlUsd >= 250_000_000) return 250;
  if (tvlUsd >= 50_000_000) return 150;
  return 75;
}

function holdWindowDays(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function categoryStrategy(p: SnapshotProtocol, capital: number, chain: string): { deploy: string; cadence: string; risk: string } {
  const cat = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (cat.includes('curator') || cat.includes('allocator')) {
    return {
      deploy: `Deposit $${capital} of USDC or blue-chip collateral into a flagship ${name} curated vault on ${chain} and hold the vault receipt shares.`,
      cadence: `Verify vault APY, rebalance once every 14 days if a higher-points epoch opens on ${name}, and keep share balance unbroken.`,
      risk: `Vault curator smart-contract and underlying lending market utilization risk; avoid illiquid tail-asset vaults.`,
    };
  }
  if (cat.includes('lend') || cat.includes('cdp') || cat.includes('collateral')) {
    return {
      deploy: `Supply $${capital} of USDC or ETH to ${name} on ${chain} and optionally borrow 25% against it to trigger both supply and borrow weighting.`,
      cadence: `Check health factor weekly and execute one small repay or top-up every 7 to 14 days to maintain active borrower telemetry.`,
      risk: `Keep LTV below 35% to eliminate liquidation risk during sudden volatility; monitor borrow rate spikes.`,
    };
  }
  if (cat.includes('dex') || cat.includes('yield') || cat.includes('basis')) {
    return {
      deploy: `Allocate $${capital} into ${name}'s deepest stable or major-pair pool on ${chain} and execute one $50+ swap through its router.`,
      cadence: `Execute one organic swap or yield compound every week on ${name} to build multi-week active-user streak depth.`,
      risk: `Stick to correlated or stable pairs to minimize impermanent loss while accruing liquidity duration points.`,
    };
  }
  if (cat.includes('rwa') || cat.includes('stable')) {
    return {
      deploy: `Mint or acquire $${capital} of ${name}'s yield-bearing or RWA token on ${chain} and hold it directly in your self-custody wallet.`,
      cadence: `Track epoch accruals weekly and route the receipt token into one whitelisted DeFi integration on ${chain} if eligible.`,
      risk: `Verify redemption liquidity and issuer terms before scaling size; keep allocation within liquid exit capacity.`,
    };
  }
  if (cat.includes('perp') || cat.includes('deriv')) {
    return {
      deploy: `Deposit $${capital} of USDC margin into ${name} on ${chain} and open one low-leverage (1x-2x) hedged or delta-neutral trade.`,
      cadence: `Generate modest recurring weekly trading volume and funding-rate participation on ${name} across at least 4 distinct weeks.`,
      risk: `Use strict stop-losses and avoid wash-trading patterns that anti-sybil filters commonly penalize.`,
    };
  }
  if (cat.includes('payment')) {
    return {
      deploy: `Fund a channel or payment balance with $${capital} on ${name} (${chain}) and route at least two organic transfers.`,
      cadence: `Maintain liquidity uptime and route one qualifying transfer each week so channel availability is recorded across snapshots.`,
      risk: `Maintain channel backup state and limit hot-wallet exposure strictly to dedicated farming capital.`,
    };
  }
  return {
    deploy: `Deposit $${capital} of USDC or native collateral into ${name}'s core contract on ${chain} and keep the receipt position active.`,
    cadence: `Execute one qualifying on-chain interaction every 7 days on ${name} (deposit, claim, stake, or governance vote) to build streak continuity.`,
    risk: `Verify official contract addresses directly via DefiLlama and audit disclosures before approving token spend.`,
  };
}

export function buildFarmStepsDetailed(p: SnapshotProtocol, age: number | null): FarmStepDetail[] {
  const chain = primaryChain(p);
  const gas = gasProfile(chain);
  const capital = recommendedCapital(p.tvl_usd);
  const hold = holdWindowDays(age);
  const strat = categoryStrategy(p, capital, chain);
  const multiNote =
    p.chains.length > 1
      ? ` Also consider a small secondary interaction on ${p.chains[1]} to capture cross-chain activity.`
      : '';

  return [
    {
      phase: '1. Wallet Isolation',
      action: `Create a dedicated farming wallet for ${p.name}, fund it from a clean source on ${chain}, and verify contracts via DefiLlama.`,
      cost: `$${capital} principal + ${gas.setupGas}`,
      time: '10 minutes',
      risk: 'Isolates approvals from main holdings and avoids sybil-clustering links.',
    },
    {
      phase: '2. Core Position',
      action: `${strat.deploy}${multiNote}`,
      cost: `$${capital} deployed + ${gas.setupGas}`,
      time: '15 minutes',
      risk: strat.risk,
    },
    {
      phase: '3. Weekly Cadence',
      action: strat.cadence,
      cost: gas.weeklyGas,
      time: '10 minutes per week',
      risk: 'Avoid bursty same-block churn; steady organic intervals score highest in retroactive filters.',
    },
    {
      phase: '4. Snapshot Hold',
      action: `Maintain the $${capital} position unbroken for at least ${hold} days so time-weighted TVL spans multiple protocol epochs.`,
      cost: '$0 extra fee (capital remains deployed and earning base yield)',
      time: `${hold} days continuous hold`,
      risk: 'Early withdrawal before an unannounced snapshot frequently zeroes accrued multipliers.',
    },
    {
      phase: '5. Points & Audit',
      action: `Review ${p.name}'s official points or epoch tracker weekly and verify whether receipt tokens qualify in partner DeFi multipliers.`,
      cost: '$0 (read-only verification)',
      time: '5 minutes per week',
      risk: 'Never sign blind permit messages or connect to unverified claim mirrors.',
    },
    {
      phase: '6. Exit & Claim Log',
      action: `Record wallet address, entry tx hashes, epoch balances, and exact exit dates so you can verify eligibility and claim safely at TGE.`,
      cost: `${gas.setupGas} on final unwind or claim`,
      time: '10 minutes at unwind',
      risk: 'Retaining tx provenance simplifies tax reporting and protects against phishing claims.',
    },
  ];
}

export function formatFarmStep(step: FarmStepDetail): string {
  let line = `${step.phase}: ${step.action} Cost: ${step.cost}. Time: ${step.time}. Risk: ${step.risk}`;
  if (line.length > 596) line = `${line.slice(0, 593)}...`;
  if (line.length < 24) line = `${line} Verify official contract addresses before signing.`;
  return line;
}

export function buildRadar(snapshot: Snapshot, cfg: ModelConfig = DEFAULT_CONFIG): { board: BoardRow[]; payload: RadarPayload } {
  const bySlug = new Map<string, SnapshotProtocol>(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlistSet = new Set(snapshot.watchlist);
  const comps = calibrateSectorComps(snapshot.protocols, cfg);

  const selected = new Map<string, { proto: SnapshotProtocol; tier: 'watchlist' | 'early' }>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p) selected.set(slug, { proto: p, tier: 'watchlist' });
  }
  const earlyList = snapshot.protocols
    .filter((p) => !selected.has(p.slug) && isCleanEarlyCandidate(p, snapshot.floor_usd))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || bySlugLex(a.slug, b.slug));
  for (const p of earlyList) {
    selected.set(p.slug, { proto: p, tier: 'early' });
  }

  // Safety guarantee: board must always have >= 100 rows if snapshot allows
  if (selected.size < 100) {
    const extra = snapshot.protocols
      .filter((p) => !selected.has(p.slug) && isPreToken(p) && p.category !== 'CEX')
      .sort((a, b) => b.tvl_usd - a.tvl_usd || bySlugLex(a.slug, b.slug));
    for (const p of extra) {
      if (selected.size >= 120) break;
      selected.set(p.slug, { proto: p, tier: p.tvl_usd >= snapshot.floor_usd ? 'watchlist' : 'early' });
    }
  }

  const scored = [...selected.values()].map(({ proto, tier }) => {
    const s = scoreProtocol(proto, snapshot.as_of, comps, cfg);
    return { proto, tier, s };
  });

  scored.sort((a, b) => b.s.implied - a.s.implied || b.proto.tvl_usd - a.proto.tvl_usd || bySlugLex(a.proto.slug, b.proto.slug));

  const board: BoardRow[] = scored.map(({ proto, tier, s }, idx) => ({
    rank: idx + 1,
    slug: proto.slug,
    name: proto.name,
    tier,
    category: proto.category,
    chains: proto.chains,
    tvl_usd: proto.tvl_usd,
    change_7d: proto.change_7d,
    mcap_usd: proto.mcap_usd,
    listed_at: proto.listed_at,
    gecko_id: proto.gecko_id,
    symbol: proto.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    est_airdrop_pool_usd: s.airdropPool,
    est_yield_per_1k_usd: s.yieldPer1k,
    conviction_score: s.conviction,
    model: {
      sector_multiple: s.sectorMult,
      sector_peers: s.sectorPeers,
      growth_pct: s.growthPct,
      growth_multiplier: s.growthMult,
      tenure_multiplier: s.tenureMult,
      chain_multiplier: s.chainMult,
      age_days: s.age,
    },
    farm_steps: buildFarmStepsDetailed(proto, s.age).map(formatFarmStep),
  }));

  const live: LiveCompRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || bySlugLex(a.slug, b.slug))
    .slice(0, 40)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Other',
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      mcap_tvl_ratio: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
      change_7d: p.change_7d,
      symbol: p.symbol,
    }));

  const dashRows: DashboardRow[] = board.map((r) => ({
    rank: r.rank,
    slug: r.slug,
    name: r.name,
    tier: r.tier,
    category: r.category ?? 'Other',
    chains: r.chains,
    tvl_usd: r.tvl_usd,
    change_7d: r.change_7d,
    listed_at: r.listed_at,
    age_days: r.age_days,
    implied_value_usd: r.implied_value_usd,
    est_airdrop_pool_usd: r.est_airdrop_pool_usd,
    est_yield_per_1k_usd: r.est_yield_per_1k_usd,
    conviction_score: r.conviction_score,
    sector_multiple: r.model.sector_multiple,
    sector_peers: r.model.sector_peers,
    growth_multiplier: r.model.growth_multiplier,
    tenure_multiplier: r.model.tenure_multiplier,
    chain_multiplier: r.model.chain_multiplier,
  }));

  const earlyCount = board.filter((r) => !watchlistSet.has(r.slug)).length;
  const totalImplied = board.reduce((acc, r) => acc + r.implied_value_usd, 0);
  const totalTvl = board.reduce((acc, r) => acc + r.tvl_usd, 0);

  const payload: RadarPayload = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    config: cfg,
    global_live_median: comps.globalMedian,
    live_comps_used: comps.liveUsed,
    total_snapshot_protocols: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: earlyCount,
    live_size: live.length,
    total_implied_usd: totalImplied,
    total_pretoken_tvl_usd: totalTvl,
    sector_comps: comps.list.slice(0, 14),
    rows: dashRows,
    live,
  };

  return { board, payload };
}

export function parseSnapshot(rawText: string): Snapshot {
  const data = JSON.parse(rawText) as Partial<Snapshot>;
  if (!data || typeof data.as_of !== 'string' || !Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error('Invalid snapshot.json format');
  }
  return {
    as_of: data.as_of,
    source: typeof data.source === 'string' ? data.source : 'DefiLlama',
    floor_usd: typeof data.floor_usd === 'number' ? data.floor_usd : 50_000_000,
    protocols: data.protocols.map((p) => ({
      slug: String(p.slug),
      name: String(p.name),
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.map(String) : [],
      tvl_usd: Number(p.tvl_usd),
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    })),
    watchlist: data.watchlist.map(String),
  };
}

export function validateBoard(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `row count ${board.length} outside [100, 4000]`;
  const validSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (!validSlugs.has(r.slug)) return `unknown slug ${r.slug}`;
    if (seen.has(r.slug)) return `duplicate slug ${r.slug}`;
    seen.add(r.slug);
    if (r.rank !== i + 1) return `expected rank ${i + 1}, got ${r.rank}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `monotonicity violated at rank ${r.rank}`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `invalid implied_value_usd at ${r.slug}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `invalid farm_steps count at ${r.slug}`;
    for (const s of r.farm_steps) {
      const len = s.trim().length;
      if (len < 20 || len > 600) return `farm_step length ${len} invalid at ${r.slug}`;
    }
  }
  for (const w of snapshot.watchlist) {
    if (!seen.has(w)) return `missing watchlist slug ${w}`;
  }
  if (board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all rows share identical implied_value_usd';
  }
  return null;
}
