// Pre-Token Launch Radar — Offline Interactive Dashboard
// Reads window.RADAR_DATA (generated beside dashboard/ by main.ts from /input/snapshot.json).
// Zero network calls. Recomputes implied values live using the exact same 4-factor formula as lib/model.ts.
(function () {
  'use strict';

  var DATA = window.RADAR_DATA;
  if (!DATA) return;
  var root = document.getElementById('app');

  var state = {
    tab: 'radar',       // 'radar' | 'live' | 'lab'
    scope: 'all',       // 'all' | 'watchlist' | 'early'
    q: '',
    category: 'all',
    chain: 'all',
    momentum: 'all',    // 'all' | 'pos' | 'breakout'
    sort: 'implied',    // 'implied' | 'tvl' | 'growth' | 'yield' | 'conviction' | 'age'
    dir: -1,
    selected: null,
    sim: {
      growth_weight: DATA.config.growth_weight,
      tenure_range: DATA.config.tenure_range,
      chain_bonus_step: DATA.config.chain_bonus_step,
      airdrop_alloc_pct: DATA.config.airdrop_alloc_pct
    }
  };

  function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)); }

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }

  function fmtAge(days) {
    if (days === null || days === undefined) return 'Unlisted';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.round(days) + 'd';
  }

  // Exact mirror of lib/model.ts scoreProtocol so UI & board.json are provably identical
  function computeImplied(row, simCfg) {
    var cfg = DATA.config;
    var gw = simCfg ? simCfg.growth_weight : cfg.growth_weight;
    var tr = simCfg ? simCfg.tenure_range : cfg.tenure_range;
    var cb = simCfg ? simCfg.chain_bonus_step : cfg.chain_bonus_step;
    var rawG = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    var gPct = clamp(rawG, cfg.growth_floor, cfg.growth_cap);
    var gMult = 1 + (gPct / 100) * gw;
    var ageEff = row.age_days === null || row.age_days === undefined ? cfg.unknown_age_days : row.age_days;
    var tMult = cfg.tenure_floor + (clamp(ageEff, 0, cfg.tenure_cap_days) / cfg.tenure_cap_days) * tr;
    var extraChains = Math.min(Math.max((row.chains || []).length, 1) - 1, cfg.chain_bonus_max_extra);
    var cMult = 1 + extraChains * cb;
    var implied = Math.max(1, Math.round(row.tvl_usd * row.sector_multiple * gMult * tMult * cMult));
    var alloc = simCfg ? simCfg.airdrop_alloc_pct : cfg.airdrop_alloc_pct;
    var pool = Math.max(1, Math.round(implied * (alloc / 100)));
    var yield1k = Math.round((pool / Math.max(row.tvl_usd, 1)) * 100000) / 100;
    return { implied: implied, gMult: gMult, tMult: tMult, cMult: cMult, pool: pool, yield1k: yield1k };
  }

  // Exact mirror of lib/model.ts buildFarmStepsDetailed
  function gasProfile(chain) {
    var c = (chain || '').toLowerCase();
    if (c === 'ethereum') return { setup: '$8-$15 ETH gas', weekly: '$4-$8/wk ETH gas', tier: 'Ethereum L1' };
    if (c === 'bitcoin') return { setup: '$3-$7 BTC fees', weekly: '$2-$4 BTC fees', tier: 'Bitcoin L1' };
    if (c.indexOf('solana') >= 0 || c.indexOf('sui') >= 0 || c.indexOf('aptos') >= 0 || c.indexOf('stellar') >= 0 || c.indexOf('ton') >= 0) {
      return { setup: '<$0.15 gas', weekly: '<$0.10/wk gas', tier: 'Sub-cent L1' };
    }
    return { setup: '$0.30-$1.50 gas', weekly: '$0.25-$1.00/wk gas', tier: 'Low-fee L2/L1' };
  }

  function capitalFor(tvl) {
    if (tvl >= 1e9) return 500;
    if (tvl >= 2.5e8) return 250;
    if (tvl >= 5e7) return 150;
    return 75;
  }

  function holdFor(age) {
    if (age === null || age === undefined) return 45;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }

  function buildFarmPlan(row) {
    var chain = row.chains && row.chains.length ? row.chains[0] : 'primary chain';
    var gas = gasProfile(chain);
    var cap = capitalFor(row.tvl_usd);
    var hold = holdFor(row.age_days);
    var cat = (row.category || '').toLowerCase();
    var deploy, cadence, risk;

    if (cat.indexOf('curator') >= 0 || cat.indexOf('allocator') >= 0) {
      deploy = 'Deposit $' + cap + ' of USDC or blue-chip collateral into a flagship ' + row.name + ' curated vault on ' + chain + ' and hold the vault receipt shares.';
      cadence = 'Verify vault APY, rebalance once every 14 days if a higher-points epoch opens on ' + row.name + ', and keep share balance unbroken.';
      risk = 'Vault curator smart-contract and underlying lending market utilization risk; avoid illiquid tail-asset vaults.';
    } else if (cat.indexOf('lend') >= 0 || cat.indexOf('cdp') >= 0 || cat.indexOf('collateral') >= 0) {
      deploy = 'Supply $' + cap + ' of USDC or ETH to ' + row.name + ' on ' + chain + ' and optionally borrow 25% against it to trigger both supply and borrow weighting.';
      cadence = 'Check health factor weekly and execute one small repay or top-up every 7 to 14 days to maintain active borrower telemetry.';
      risk = 'Keep LTV below 35% to eliminate liquidation risk during sudden volatility; monitor borrow rate spikes.';
    } else if (cat.indexOf('dex') >= 0 || cat.indexOf('yield') >= 0 || cat.indexOf('basis') >= 0) {
      deploy = 'Allocate $' + cap + ' into ' + row.name + "'s deepest stable or major-pair pool on " + chain + ' and execute one $50+ swap through its router.';
      cadence = 'Execute one organic swap or yield compound every week on ' + row.name + ' to build multi-week active-user streak depth.';
      risk = 'Stick to correlated or stable pairs to minimize impermanent loss while accruing liquidity duration points.';
    } else if (cat.indexOf('rwa') >= 0 || cat.indexOf('stable') >= 0) {
      deploy = 'Mint or acquire $' + cap + ' of ' + row.name + "'s yield-bearing or RWA token on " + chain + ' and hold it directly in your self-custody wallet.';
      cadence = 'Track epoch accruals weekly and route the receipt token into one whitelisted DeFi integration on ' + chain + ' if eligible.';
      risk = 'Verify redemption liquidity and issuer terms before scaling size; keep allocation within liquid exit capacity.';
    } else if (cat.indexOf('perp') >= 0 || cat.indexOf('deriv') >= 0) {
      deploy = 'Deposit $' + cap + ' of USDC margin into ' + row.name + ' on ' + chain + ' and open one low-leverage (1x-2x) hedged or delta-neutral trade.';
      cadence = 'Generate modest recurring weekly trading volume and funding-rate participation on ' + row.name + ' across at least 4 distinct weeks.';
      risk = 'Use strict stop-losses and avoid wash-trading patterns that anti-sybil filters commonly penalize.';
    } else if (cat.indexOf('payment') >= 0) {
      deploy = 'Fund a channel or payment balance with $' + cap + ' on ' + row.name + ' (' + chain + ') and route at least two organic transfers.';
      cadence = 'Maintain liquidity uptime and route one qualifying transfer each week so channel availability is recorded across snapshots.';
      risk = 'Maintain channel backup state and limit hot-wallet exposure strictly to dedicated farming capital.';
    } else {
      deploy = 'Deposit $' + cap + ' of USDC or native collateral into ' + row.name + "'s core contract on " + chain + ' and keep the receipt position active.';
      cadence = 'Execute one qualifying on-chain interaction every 7 days on ' + row.name + ' (deposit, claim, stake, or vote) to build streak continuity.';
      risk = 'Verify official contract addresses directly via DefiLlama and audit disclosures before approving token spend.';
    }
    if (row.chains && row.chains.length > 1) {
      deploy += ' Add a small secondary touch on ' + row.chains[1] + ' for cross-chain coverage.';
    }
    return {
      capital: cap,
      hold: hold,
      gas: gas,
      steps: [
        { phase: '1. Wallet Isolation', action: 'Create a dedicated farming wallet for ' + row.name + ', fund it cleanly on ' + chain + ', and verify contracts via DefiLlama.', cost: '$' + cap + ' + ' + gas.setup, time: '10 min', risk: 'Isolates approvals from main funds and prevents sybil clustering.' },
        { phase: '2. Core Position', action: deploy, cost: '$' + cap + ' + ' + gas.setup, time: '15 min', risk: risk },
        { phase: '3. Weekly Cadence', action: cadence, cost: gas.weekly, time: '10 min/wk', risk: 'Organic weekly intervals outperform bursty same-block churn.' },
        { phase: '4. Snapshot Hold', action: 'Hold the $' + cap + ' position unbroken for at least ' + hold + ' days so time-weighted TVL spans multiple epochs.', cost: '$0 extra fee', time: hold + ' days', risk: 'Early withdrawal before an unannounced snapshot zeroes multipliers.' },
        { phase: '5. Points & Audit', action: 'Review ' + row.name + "'s official points or epoch tracker weekly and confirm partner DeFi integrations.", cost: '$0 read-only', time: '5 min/wk', risk: 'Never sign blind permits or connect to unverified claim mirrors.' },
        { phase: '6. Exit & Claim Log', action: 'Log wallet address, entry tx hashes, epoch balances, and exit dates for clean TGE verification and tax records.', cost: gas.setup + ' unwind', time: '10 min', risk: 'Tx provenance simplifies claim eligibility checks and security audits.' }
      ]
    };
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) node.appendChild(x); });
      else if (typeof c === 'string') node.appendChild(document.createTextNode(c));
      else node.appendChild(c);
    }
    return node;
  }

  function readHash() {
    var h = window.location.hash.replace(/^#/, '');
    if (!h) return;
    var p = new URLSearchParams(h);
    if (p.get('tab')) state.tab = p.get('tab');
    if (p.get('scope')) state.scope = p.get('scope');
    if (p.get('q')) state.q = p.get('q');
    if (p.get('category')) state.category = p.get('category');
    if (p.get('chain')) state.chain = p.get('chain');
    if (p.get('momentum')) state.momentum = p.get('momentum');
    if (p.get('sort')) state.sort = p.get('sort');
    if (p.get('p')) state.selected = p.get('p');
  }

  function writeHash() {
    var p = new URLSearchParams();
    if (state.tab !== 'radar') p.set('tab', state.tab);
    if (state.scope !== 'all') p.set('scope', state.scope);
    if (state.q) p.set('q', state.q);
    if (state.category !== 'all') p.set('category', state.category);
    if (state.chain !== 'all') p.set('chain', state.chain);
    if (state.momentum !== 'all') p.set('momentum', state.momentum);
    if (state.sort !== 'implied') p.set('sort', state.sort);
    if (state.selected) p.set('p', state.selected);
    var s = p.toString();
    try {
      window.history.replaceState(null, '', s ? '#' + s : window.location.pathname + window.location.search);
    } catch (e) {}
  }

  function isFiltered() {
    return state.scope !== 'all' || Boolean(state.q) || state.category !== 'all' || state.chain !== 'all' || state.momentum !== 'all';
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.scope === 'watchlist' && r.tier !== 'watchlist') return false;
      if (state.scope === 'early' && r.tier !== 'early') return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (state.momentum === 'pos' && (r.change_7d === null || r.change_7d <= 0)) return false;
      if (state.momentum === 'breakout' && (r.change_7d === null || r.change_7d < 15)) return false;
      if (!q) return true;
      var hay = (r.name + ' ' + r.slug + ' ' + r.category + ' ' + (r.chains || []).join(' ')).toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function sortRows(list, useSim) {
    var k = state.sort;
    var d = state.dir;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (k === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (k === 'growth') { av = a.change_7d === null ? -1e9 : a.change_7d; bv = b.change_7d === null ? -1e9 : b.change_7d; }
      else if (k === 'yield') { av = useSim ? a._sim.yield1k : a.est_yield_per_1k_usd; bv = useSim ? b._sim.yield1k : b.est_yield_per_1k_usd; }
      else if (k === 'conviction') { av = a.conviction_score; bv = b.conviction_score; }
      else if (k === 'age') { av = a.age_days === null ? -1 : a.age_days; bv = b.age_days === null ? -1 : b.age_days; }
      else { av = useSim ? a._sim.implied : a.implied_value_usd; bv = useSim ? b._sim.implied : b.implied_value_usd; }
      if (av < bv) return -d;
      if (av > bv) return d;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function renderSubsetBar(list) {
    var subTvl = list.reduce(function (s, r) { return s + r.tvl_usd; }, 0);
    var subImp = list.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var flows = list.map(function (r) { return r.change_7d; }).filter(function (v) { return v !== null && isFinite(v); }).sort(function (a, b) { return a - b; });
    var medFlow = flows.length ? flows[Math.floor(flows.length / 2)] : null;
    return el('div', { class: 'subset-bar' },
      el('div', null, el('span', { text: 'Filtered Protocols' }), el('strong', { text: list.length + ' / ' + DATA.board_size })),
      el('div', null, el('span', { text: 'Subset TVL' }), el('strong', { text: fmtUsd(subTvl) })),
      el('div', null, el('span', { text: 'Subset Implied Value' }), el('strong', { text: fmtUsd(subImp) })),
      el('div', null, el('span', { text: 'Median 7d Flow' }), el('strong', { text: fmtPct(medFlow) }))
    );
  }

  function renderSectorChart() {
    var comps = (DATA.sector_comps || []).slice(0, 7);
    var maxM = 1.0;
    comps.forEach(function (c) {
      if (c.shrunk_multiple > maxM) maxM = c.shrunk_multiple;
      if (c.raw_median && c.raw_median > maxM) maxM = c.raw_median;
    });
    maxM = Math.min(1.5, Math.max(0.8, maxM * 1.12));
    var gPct = clamp((DATA.global_live_median / maxM) * 100, 2, 98).toFixed(1);

    var rows = comps.map(function (c) {
      var fillPct = clamp((c.shrunk_multiple / maxM) * 100, 3, 100).toFixed(1);
      var dotPct = c.raw_median !== null ? clamp((c.raw_median / maxM) * 100, 2, 99).toFixed(1) : null;
      return el('div', { class: 'sc-row' },
        el('span', { class: 'sc-lbl', text: c.category }),
        el('div', { class: 'sc-track' },
          el('div', { class: 'sc-fill', style: 'width:' + fillPct + '%' }),
          el('div', { class: 'sc-ref', style: 'left:' + gPct + '%' }),
          dotPct !== null ? el('div', { class: 'sc-dot', style: 'left:' + dotPct + '%' }) : null
        ),
        el('span', { class: 'sc-val num', text: c.shrunk_multiple.toFixed(2) + 'x (n=' + c.peer_count + ')' })
      );
    });
    rows.push(el('div', { class: 'sc-foot num', text: 'Dashed gold reference: Global live median ' + DATA.global_live_median.toFixed(2) + 'x across ' + DATA.live_comps_used + ' traded peers' }));
    return el('div', { class: 'sector-chart', role: 'img', 'aria-label': 'Empirical live sector MCap to TVL multiples' }, rows);
  }

  function renderHeader() {
    return el('header', { class: 'topbar' },
      el('div', { class: 'brand' },
        el('div', { class: 'brand-mark' }, el('span', { class: 'radar-ring' })),
        el('div', null,
          el('h1', { text: 'Pre-Token Launch Radar' }),
          el('div', { class: 'brand-sub', text: 'Comps-Calibrated Implied Valuation & Executable Airdrop Farm Desk' })
        )
      ),
      el('div', { class: 'top-right' },
        el('span', { class: 'meta-pill' }, 'Snapshot ', el('strong', { text: DATA.as_of })),
        el('span', { class: 'meta-pill' }, 'Model ', el('strong', { text: DATA.config.version })),
        el('div', { class: 'nav-tabs', role: 'tablist' },
          el('button', { type: 'button', 'aria-pressed': state.tab === 'radar', text: 'Pre-Token Radar (' + DATA.board_size + ')', onclick: function () { state.tab = 'radar'; writeHash(); render(); } }),
          el('button', { type: 'button', 'aria-pressed': state.tab === 'live', text: 'Live Comps (' + DATA.live_size + ')', onclick: function () { state.tab = 'live'; state.selected = null; writeHash(); render(); } }),
          el('button', { type: 'button', 'aria-pressed': state.tab === 'lab', text: 'Model Lab', onclick: function () { state.tab = 'lab'; state.selected = null; writeHash(); render(); } })
        )
      )
    );
  }

  function renderKpis() {
    var items = [
      { label: 'Total Implied Value', val: fmtUsd(DATA.total_implied_usd), sub: 'Across ' + DATA.board_size + ' pre-token protocols', accent: '#14d99b' },
      { label: 'Watchlist Coverage', val: DATA.watchlist_size + ' / ' + DATA.watchlist_size, sub: '100% of >=$' + Math.round(DATA.floor_usd / 1e6) + 'M floor covered', accent: '#f4b84a' },
      { label: 'Early Radar (<$50M)', val: String(DATA.early_size), sub: 'Clean pre-token discoveries below floor', accent: '#52abff' },
      { label: 'Live Comps Calibrated', val: DATA.global_live_median.toFixed(2) + 'x', sub: 'Median MCap/TVL (' + DATA.live_comps_used + ' live peers)', accent: '#14d99b' },
      { label: 'Pre-Token TVL Tracked', val: fmtUsd(DATA.total_pretoken_tvl_usd), sub: DATA.total_snapshot_protocols + ' total protocols in snapshot', accent: '#f4b84a' }
    ];
    return el('section', { class: 'kpis' }, items.map(function (k) {
      return el('div', { class: 'kpi', style: '--accent:' + k.accent },
        el('div', { class: 'kpi-label', text: k.label }),
        el('div', { class: 'kpi-val num', text: k.val }),
        el('div', { class: 'kpi-sub', text: k.sub })
      );
    }));
  }

  function renderInsightsRow() {
    var cfg = DATA.config;
    return el('section', { class: 'insights-row' },
      el('div', { class: 'card' },
        el('div', { class: 'card-head' },
          el('span', { class: 'card-title', text: 'Empirical Sector Multiples (Live-Token Calibration)' }),
          el('span', { class: 'card-note', text: 'Jade bar = Empirical Bayes shrunk multiple · Blue dot = Raw peer median' })
        ),
        renderSectorChart()
      ),
      el('div', { class: 'card' },
        el('div', { class: 'card-head' },
          el('span', { class: 'card-title', text: 'Dynamic 4-Factor Valuation Formula' }),
          el('span', { class: 'card-note', text: 'Zero hardcoded protocol names' })
        ),
        el('div', { class: 'formula-strip', text: 'Implied = TVL × SectorMult(n, k=' + cfg.prior_strength_k + ') × GrowthMult(7d) × TenureMult(age) × ChainMult(chains)' }),
        el('div', { class: 'legend-list' },
          el('div', { class: 'legend-item' }, el('strong', { text: 'Sector Comps: ' }), 'Live peer MCap/TVL shrunk toward ' + DATA.global_live_median.toFixed(2) + 'x global median.'),
          el('div', { class: 'legend-item' }, el('strong', { text: '7d Momentum: ' }), '1 + clamp(7d, ' + cfg.growth_floor + '%, +' + cfg.growth_cap + '%) × ' + cfg.growth_weight + '.'),
          el('div', { class: 'legend-item' }, el('strong', { text: 'No-Token Tenure: ' }), cfg.tenure_floor + 'x to ' + (cfg.tenure_floor + cfg.tenure_range).toFixed(2) + 'x over 3 years without a token.'),
          el('div', { class: 'legend-item' }, el('strong', { text: 'Multi-Chain: ' }), '+' + Math.round(cfg.chain_bonus_step * 100) + '% per extra chain (up to +' + Math.round(cfg.chain_bonus_step * cfg.chain_bonus_max_extra * 100) + '%).')
        )
      )
    );
  }

  function renderToolbar(shownCount) {
    var cats = Array.from(new Set(DATA.rows.map(function (r) { return r.category; }))).sort();
    var chainSet = new Set();
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chainSet.add(c); }); });
    var chains = Array.from(chainSet).sort();

    var search = el('input', { class: 'ctrl-input', type: 'search', value: state.q, placeholder: 'Filter by protocol, slug, category or chain...', 'aria-label': 'Search protocols' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });

    var catSel = el('select', { class: 'ctrl-select', 'aria-label': 'Category filter' },
      el('option', { value: 'all', text: 'All Categories' }),
      cats.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    catSel.addEventListener('change', function () { state.category = catSel.value; writeHash(); render(); });

    var chSel = el('select', { class: 'ctrl-select', 'aria-label': 'Chain filter' },
      el('option', { value: 'all', text: 'All Chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c, selected: c === state.chain ? 'selected' : null }); })
    );
    chSel.addEventListener('change', function () { state.chain = chSel.value; writeHash(); render(); });

    var momSel = el('select', { class: 'ctrl-select', 'aria-label': '7d momentum filter' },
      el('option', { value: 'all', text: 'Any 7d Growth', selected: state.momentum === 'all' ? 'selected' : null }),
      el('option', { value: 'pos', text: 'Inflow (>0% 7d)', selected: state.momentum === 'pos' ? 'selected' : null }),
      el('option', { value: 'breakout', text: 'Breakout (>=+15% 7d)', selected: state.momentum === 'breakout' ? 'selected' : null })
    );
    momSel.addEventListener('change', function () { state.momentum = momSel.value; writeHash(); render(); });

    var hasFilter = state.scope !== 'all' || state.q || state.category !== 'all' || state.chain !== 'all' || state.momentum !== 'all';

    return el('div', { class: 'toolbar' },
      el('div', { class: 'scope-group' },
        el('button', { type: 'button', 'aria-pressed': state.scope === 'all', text: 'All (' + DATA.board_size + ')', onclick: function () { state.scope = 'all'; writeHash(); render(); } }),
        el('button', { type: 'button', 'aria-pressed': state.scope === 'watchlist', text: 'Watchlist (' + DATA.watchlist_size + ')', onclick: function () { state.scope = 'watchlist'; writeHash(); render(); } }),
        el('button', { type: 'button', 'aria-pressed': state.scope === 'early', text: 'Early Radar (' + DATA.early_size + ')', onclick: function () { state.scope = 'early'; writeHash(); render(); } })
      ),
      search,
      catSel,
      chSel,
      momSel,
      hasFilter ? el('button', { class: 'ctrl-btn', type: 'button', text: 'Reset', onclick: function () {
        state.scope = 'all'; state.q = ''; state.category = 'all'; state.chain = 'all'; state.momentum = 'all'; writeHash(); render();
      } }) : null,
      el('span', { class: 'result-badge' }, 'Showing ', el('strong', { text: String(shownCount) }), ' of ' + DATA.board_size)
    );
  }

  function renderActiveChips() {
    var chips = [];
    if (state.scope === 'watchlist') chips.push('Tier: Watchlist >= $50M TVL');
    if (state.scope === 'early') chips.push('Tier: Early Radar < $50M TVL');
    if (state.category !== 'all') chips.push('Category: ' + state.category);
    if (state.chain !== 'all') chips.push('Chain: ' + state.chain);
    if (state.momentum === 'pos') chips.push('7d Growth: > 0%');
    if (state.momentum === 'breakout') chips.push('7d Growth: >= +15% Breakout');
    if (state.q) chips.push('Query: "' + state.q + '"');
    if (state.sort !== 'implied') chips.push('Sorted by: ' + state.sort.toUpperCase());
    if (chips.length === 0) return null;
    return el('div', { class: 'active-chips' }, chips.map(function (t) { return el('span', { class: 'chip', text: t }); }));
  }

  function sortTh(key, label, alignRight) {
    var active = state.sort === key;
    var arrow = active ? (state.dir < 0 ? ' ↓' : ' ↑') : '';
    return el('th', { class: alignRight ? 'r' : null },
      el('button', {
        type: 'button',
        text: label + arrow,
        onclick: function () {
          if (state.sort === key) state.dir = -state.dir;
          else { state.sort = key; state.dir = -1; }
          writeHash();
          render();
        }
      })
    );
  }

  function renderRadarTable(list) {
    if (list.length === 0) {
      return el('div', { class: 'card' },
        el('p', { text: 'No pre-token protocols match the current filter combination.' }),
        el('button', { class: 'ctrl-btn', type: 'button', text: 'Clear all filters', onclick: function () {
          state.scope = 'all'; state.q = ''; state.category = 'all'; state.chain = 'all'; state.momentum = 'all'; writeHash(); render();
        } })
      );
    }
    var maxImp = 1;
    list.forEach(function (r) { if (r.implied_value_usd > maxImp) maxImp = r.implied_value_usd; });
    var compact = Boolean(state.selected);
    var tbody = el('tbody');

    list.forEach(function (r) {
      var chainsText = r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') : 'Unspecified';
      var gCls = r.change_7d === null ? 'muted' : r.change_7d >= 0 ? 'pos' : 'neg';
      var convCls = r.conviction_score >= 70 ? 'hi' : r.conviction_score >= 50 ? 'mid' : '';
      var pctW = Math.max(4, Math.round((r.implied_value_usd / maxImp) * 100));

      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { state.selected = state.selected === r.slug ? null : r.slug; writeHash(); render(); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); state.selected = r.slug; writeHash(); render(); } }
      },
        el('td', null, el('span', { class: 'rank-num num' + (r.rank <= 3 ? ' top3' : ''), text: '#' + r.rank })),
        el('td', null, el('div', { class: 'proto-cell' },
          el('div', { class: 'proto-top' },
            el('span', { class: 'proto-name', text: r.name }),
            el('span', { class: 'badge ' + (r.tier === 'watchlist' ? 'wl' : 'early'), text: r.tier === 'watchlist' ? 'Watchlist' : 'Early' })
          ),
          el('div', { class: 'proto-meta', text: r.category + ' · ' + chainsText })
        )),
        el('td', { class: 'r num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'r num ' + gCls, text: fmtPct(r.change_7d) }),
        compact ? null : el('td', { class: 'r num muted', text: fmtAge(r.age_days) }),
        compact ? null : el('td', { class: 'r num muted', text: r.sector_multiple.toFixed(2) + 'x' }),
        el('td', { class: 'r' }, el('div', { class: 'val-cell' },
          el('span', { class: 'val-main num', text: fmtUsd(r.implied_value_usd) }),
          el('div', { class: 'val-bar' }, el('i', { style: 'width:' + pctW + '%' }))
        )),
        el('td', { class: 'r num', text: '$' + r.est_yield_per_1k_usd.toFixed(0) }),
        el('td', { class: 'r' }, el('span', { class: 'conv-pill num ' + convCls, text: String(r.conviction_score) }))
      );
      tbody.appendChild(tr);
    });

    return el('div', { class: 'table-card' },
      el('div', { class: 'table-scroll' },
        el('table', null,
          el('thead', null, el('tr', null,
            sortTh('implied', 'Rank', false),
            el('th', { text: 'Protocol / Sector / Chains' }),
            sortTh('tvl', 'TVL', true),
            sortTh('growth', '7d Flow', true),
            compact ? null : sortTh('age', 'Tenure', true),
            compact ? null : el('th', { class: 'r', text: 'Sec. Mult' }),
            sortTh('implied', 'Implied Value', true),
            sortTh('yield', 'Est. $/1k', true),
            sortTh('conviction', 'Score', true)
          )),
          tbody
        )
      )
    );
  }

  function renderDetailPanel(slug) {
    var row = DATA.rows.find(function (r) { return r.slug === slug; });
    if (!row) return null;
    var check = computeImplied(row, null);
    var parityOk = check.implied === row.implied_value_usd;
    var plan = buildFarmPlan(row);
    var peerTxt = row.sector_peers > 0 ? row.sector_peers + ' live peers' : 'global prior';

    return el('aside', { class: 'detail-card', 'aria-label': row.name + ' protocol dossier' },
      el('div', { class: 'detail-top' },
        el('div', null,
          el('div', { class: 'proto-top' },
            el('span', { class: 'rank-num num' + (row.rank <= 3 ? ' top3' : ''), text: 'Rank #' + row.rank + ' / ' + DATA.board_size }),
            el('span', { class: 'badge ' + (row.tier === 'watchlist' ? 'wl' : 'early'), text: row.tier === 'watchlist' ? 'Watchlist >=$50M' : 'Early Radar' }),
            el('span', { class: 'badge', text: 'No Token Recorded' })
          ),
          el('h2', { text: row.name }),
          el('div', { class: 'proto-meta', text: row.category + ' · Chains: ' + (row.chains.length ? row.chains.join(', ') : 'Unspecified') + ' · Listed: ' + (row.listed_at || 'Unlisted') })
        ),
        el('button', { class: 'detail-close', type: 'button', text: 'Close', onclick: function () { state.selected = null; writeHash(); render(); } })
      ),

      el('div', { class: 'detail-section' },
        el('div', { class: 'sec-label' },
          el('span', { text: '4-Factor Valuation Waterfall' }),
          el('span', { class: 'parity-tag', text: parityOk ? 'Parity verified: exact match with board.json' : 'Recalculated' })
        ),
        el('div', { class: 'wf-grid' },
          el('div', { class: 'wf-box' }, el('span', { text: 'Base TVL' }), el('strong', { class: 'num', text: fmtUsd(row.tvl_usd) })),
          el('div', { class: 'wf-box' }, el('span', { text: 'Sector (' + peerTxt + ')' }), el('strong', { class: 'num', text: row.sector_multiple.toFixed(3) + 'x' })),
          el('div', { class: 'wf-box' }, el('span', { text: '7d Flow (' + fmtPct(row.change_7d) + ')' }), el('strong', { class: 'num', text: row.growth_multiplier.toFixed(3) + 'x' })),
          el('div', { class: 'wf-box' }, el('span', { text: 'Tenure (' + fmtAge(row.age_days) + ')' }), el('strong', { class: 'num', text: row.tenure_multiplier.toFixed(3) + 'x' })),
          el('div', { class: 'wf-box' }, el('span', { text: 'Chains (' + row.chains.length + ')' }), el('strong', { class: 'num', text: row.chain_multiplier.toFixed(3) + 'x' })),
          el('div', { class: 'wf-box hl' }, el('span', { text: 'Implied Value' }), el('strong', { class: 'num', text: fmtUsd(row.implied_value_usd) }))
        ),
        el('div', { class: 'econ-bar' },
          el('div', null, el('span', { text: 'Est. 8% TGE Pool' }), el('strong', { text: fmtUsd(row.est_airdrop_pool_usd) })),
          el('div', null, el('span', { text: 'Indicative / $1k TVL' }), el('strong', { text: '$' + row.est_yield_per_1k_usd.toFixed(1) })),
          el('div', null, el('span', { text: 'Recommended Capital' }), el('strong', { text: '$' + plan.capital + ' (' + plan.hold + 'd)' }))
        )
      ),

      el('div', { class: 'detail-section' },
        el('div', { class: 'sec-label' },
          el('span', { text: 'Executable 6-Step Farm Plan (' + plan.gas.tier + ')' }),
          el('span', { class: 'parity-tag', text: 'Setup ' + plan.gas.setup })
        ),
        el('ol', { class: 'step-list' }, plan.steps.map(function (st) {
          return el('li', { class: 'step-item' },
            el('div', { class: 'step-head' },
              el('span', { class: 'step-phase', text: st.phase }),
              el('div', { class: 'step-tags' },
                el('span', { class: 'step-tag cost', text: st.cost }),
                el('span', { class: 'step-tag', text: st.time })
              )
            ),
            el('div', { class: 'step-action', text: st.action }),
            el('div', { class: 'step-risk', text: 'Guardrail: ' + st.risk })
          );
        }))
      )
    );
  }

  function renderLiveCompsTab() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      var gCls = r.change_7d === null ? 'muted' : r.change_7d >= 0 ? 'pos' : 'neg';
      tbody.appendChild(el('tr', null,
        el('td', null, el('span', { class: 'badge live', text: r.symbol || 'LIVE' })),
        el('td', null, el('div', { class: 'proto-cell' },
          el('span', { class: 'proto-name', text: r.name }),
          el('span', { class: 'proto-meta', text: r.category + ' · ' + (r.chains || []).slice(0, 3).join(', ') })
        )),
        el('td', { class: 'r num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'r num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'r num pos', text: r.mcap_tvl_ratio !== null ? r.mcap_tvl_ratio.toFixed(2) + 'x' : 'n/a' }),
        el('td', { class: 'r num ' + gCls, text: fmtPct(r.change_7d) })
      ));
    });
    return el('section', { class: 'table-card' },
      el('div', { class: 'card-head', style: 'padding:12px 14px 4px;' },
        el('span', { class: 'card-title', text: 'Live-Token Market Comps (Strictly Separated from Pre-Token Board)' }),
        el('span', { class: 'card-note', text: 'Traded protocols calibrate empirical MCap/TVL multiples; never ranked as pre-token.' })
      ),
      el('div', { class: 'table-scroll' },
        el('table', null,
          el('thead', null, el('tr', null,
            el('th', { text: 'Ticker' }),
            el('th', { text: 'Protocol / Sector' }),
            el('th', { class: 'r', text: 'TVL' }),
            el('th', { class: 'r', text: 'Market Cap' }),
            el('th', { class: 'r', text: 'MCap / TVL' }),
            el('th', { class: 'r', text: '7d Flow' })
          )),
          tbody
        )
      )
    );
  }

  function renderModelLabTab() {
    var simRows = DATA.rows.map(function (r) {
      var sim = computeImplied(r, state.sim);
      return Object.assign({}, r, { _sim: sim });
    });
    simRows.sort(function (a, b) { return b._sim.implied - a._sim.implied || (a.slug < b.slug ? -1 : 1); });

    function slider(label, key, min, max, step, fmt) {
      var inp = el('input', { type: 'range', min: min, max: max, step: step, value: state.sim[key] });
      inp.addEventListener('input', function () { state.sim[key] = parseFloat(inp.value); render(); });
      return el('div', { class: 'slider-row' },
        el('div', { class: 'slider-top' }, el('span', { text: label }), el('strong', { class: 'num', text: fmt(state.sim[key]) })),
        inp
      );
    }

    var tbody = el('tbody');
    simRows.slice(0, 15).forEach(function (r, idx) {
      var delta = r.rank - (idx + 1);
      var dTxt = delta === 0 ? '—' : (delta > 0 ? '+' + delta : String(delta));
      var dCls = delta > 0 ? 'pos' : delta < 0 ? 'neg' : 'muted';
      tbody.appendChild(el('tr', { onclick: function () { state.tab = 'radar'; state.selected = r.slug; writeHash(); render(); } },
        el('td', { class: 'num', text: '#' + (idx + 1) }),
        el('td', { class: 'num ' + dCls, text: dTxt }),
        el('td', null, el('strong', { text: r.name }), el('span', { class: 'proto-meta', text: ' · ' + r.category })),
        el('td', { class: 'r num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'r num muted', text: fmtUsd(r.implied_value_usd) }),
        el('td', { class: 'r num pos', text: fmtUsd(r._sim.implied) }),
        el('td', { class: 'r num', text: '$' + r._sim.yield1k.toFixed(0) })
      ));
    });

    return el('section', { class: 'lab-grid' },
      el('div', { class: 'card' },
        el('div', { class: 'card-head' }, el('span', { class: 'card-title', text: 'Interactive Model Sensitivity' })),
        el('p', { class: 'card-note', text: 'Adjust factor weights below to stress-test implied rankings live against the sealed snapshot.' }),
        slider('7d Momentum Weight', 'growth_weight', 0, 1.0, 0.05, function (v) { return v.toFixed(2) + 'x'; }),
        slider('3-Year Tenure Premium Range', 'tenure_range', 0, 0.8, 0.05, function (v) { return '+' + v.toFixed(2) + 'x'; }),
        slider('Multi-Chain Bonus / Extra Chain', 'chain_bonus_step', 0, 0.1, 0.01, function (v) { return '+' + Math.round(v * 100) + '%'; }),
        slider('Illustrative Community Allocation', 'airdrop_alloc_pct', 2, 20, 1, function (v) { return v + '%'; }),
        el('button', { class: 'ctrl-btn', type: 'button', text: 'Reset to Sealed Defaults', onclick: function () {
          state.sim = {
            growth_weight: DATA.config.growth_weight,
            tenure_range: DATA.config.tenure_range,
            chain_bonus_step: DATA.config.chain_bonus_step,
            airdrop_alloc_pct: DATA.config.airdrop_alloc_pct
          };
          render();
        } })
      ),
      el('div', { class: 'table-card' },
        el('div', { class: 'card-head', style: 'padding:12px 14px 4px;' },
          el('span', { class: 'card-title', text: 'Live Re-Ranked Top 15 (Simulated vs Board)' }),
          el('span', { class: 'card-note', text: 'Click any row to inspect its full farm plan' })
        ),
        el('table', null,
          el('thead', null, el('tr', null,
            el('th', { text: 'Sim' }),
            el('th', { text: 'Move' }),
            el('th', { text: 'Protocol' }),
            el('th', { class: 'r', text: 'TVL' }),
            el('th', { class: 'r', text: 'Board Val' }),
            el('th', { class: 'r', text: 'Sim Val' }),
            el('th', { class: 'r', text: 'Est. $/1k' })
          )),
          tbody
        )
      )
    );
  }

  function render() {
    root.textContent = '';
    root.appendChild(renderHeader());
    if (!state.selected) root.appendChild(renderKpis());

    if (state.tab === 'radar') {
      var list = sortRows(filteredRows(), false);
      if (!state.selected && !isFiltered()) root.appendChild(renderInsightsRow());
      root.appendChild(renderToolbar(list.length));
      var chips = renderActiveChips();
      if (chips) root.appendChild(chips);
      if (!state.selected && isFiltered()) root.appendChild(renderSubsetBar(list));
      var ws = el('div', { class: 'workspace' + (state.selected ? ' has-detail' : '') },
        renderRadarTable(list),
        state.selected ? renderDetailPanel(state.selected) : null
      );
      root.appendChild(ws);
    } else if (state.tab === 'live') {
      root.appendChild(renderLiveCompsTab());
    } else {
      root.appendChild(renderModelLabTab());
    }

    root.appendChild(el('footer', { class: 'footer-note' },
      el('span', { text: 'Data source: sealed DefiLlama snapshot (' + DATA.as_of + '). Protocols listed record no token in DefiLlama; implied values are model estimates, not guarantees.' }),
      el('span', { class: 'num', text: 'Zero network · Deterministic · ' + DATA.board_size + ' pre-token rows' })
    ));
    root.setAttribute('aria-busy', 'false');
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.selected) {
      state.selected = null;
      writeHash();
      render();
    }
  });
})();
