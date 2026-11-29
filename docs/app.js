/* 資産ダッシュボード 画面・状態管理。金額計算は logic.js のみ（ここで再実装しない）。 */
(function () {
  'use strict';
  const L = self.Logic, Sync = self.Sync, Chart = self.Chart;
  const VERSION = '1.8.0';
  const K_DATA = 'asset-app:data', K_SET = 'asset-app:settings', K_PREF = 'asset-app:prefs';
  const ACCOUNTS = [
    { id: 'nisa_t', label: 'NISA つみたて投資枠' }, { id: 'nisa_g', label: 'NISA 成長投資枠' },
    { id: 'ideco', label: 'iDeCo' }, { id: 'tokutei', label: '特定口座' },
    { id: 'nisa_old', label: '旧NISA' }, { id: 'crypto', label: '暗号資産' }, { id: 'other', label: 'その他' }];
  const COINS = [['BTC', 'Bitcoin'], ['ETH', 'Ethereum'], ['XRP', 'XRP'], ['SOL', 'Solana'], ['DOGE', 'Dogecoin'], ['ADA', 'Cardano'],
    ['LTC', 'Litecoin'], ['BCH', 'Bitcoin Cash'], ['LINK', 'Chainlink'], ['AVAX', 'Avalanche'], ['DOT', 'Polkadot'], ['XLM', 'Stellar']];
  const TYPE_DESC = { fund: '投資信託（基準価額・1万口あたり）', us: '米国株・ETF（米ドル建て）', crypto: '暗号資産（米ドル建て・Coinbase）' };
  const PRICE_LABEL = { fund: '基準価額', us: '株価', crypto: '価格' };
  const ACC = Object.fromEntries(ACCOUNTS.map((a) => [a.id, a.label]));
  const RANGES = [['1M', 31], ['3M', 92], ['6M', 183], ['1Y', 366], ['3Y', 1096], ['全期間', 0]];
  const SERIES = ['--s1', '--s2', '--s3', '--s4', '--s5', '--s6', '--s7', '--s8'];
  const WORKFLOW = 'fetch.yml';      // データrepoの時価取得ワークフロー
  const FETCH_TIMEOUT = 150000;      // 取得完了を待つ上限（通常40〜60秒）

  const params = new URLSearchParams(location.search);
  const DEMO = params.get('demo') === '1';
  if (params.get('dev')) Sync.setDev(params.get('dev'));

  // ---------- 状態 ----------
  const S = {
    data: { v: 1, assets: {}, entries: [], pfunds: {}, pfTx: [], updatedAt: null },
    settings: { owner: 'fugangliang', repo: 'asset-app-data', token: '', pass: '' },
    prices: {}, status: null, index: null,
    range: '1Y', allocBy: 'account', cur: 'JPY', hideIdeco: false, hideFunds: false, form: null, busy: false, lastError: null,
  };
  /** 旧版のデータ（ファンド出資の欄がない）を読んでも壊れないよう補う */
  function norm(d) {
    if (!d.pfunds || typeof d.pfunds !== 'object') d.pfunds = {};
    if (!Array.isArray(d.pfTx)) d.pfTx = [];
    return d;
  }
  const dataCount = () => S.data.entries.length + S.data.pfTx.length + Object.keys(S.data.pfunds).length;
  function loadLocal() {
    try { const d = JSON.parse(localStorage.getItem(K_DATA)); if (d && d.entries) S.data = norm(d); } catch (e) { /* 初回 */ }
    try { Object.assign(S.settings, JSON.parse(localStorage.getItem(K_SET)) || {}); } catch (e) { /* 初回 */ }
    try { const p = JSON.parse(localStorage.getItem(K_PREF)) || {}; if (p.cur === 'USD') S.cur = 'USD'; S.hideIdeco = !!p.hideIdeco; S.hideFunds = !!p.hideFunds; } catch (e) { /* 初回 */ }
    Sync.setConfig(S.settings);
    if (DEMO) S.data = demoData();
  }
  const savePrefs = () => { try { localStorage.setItem(K_PREF, JSON.stringify({ cur: S.cur, hideIdeco: S.hideIdeco, hideFunds: S.hideFunds })); } catch (e) { /* 保存不可でも続行 */ } };
  function saveData(opts) {
    S.data.updatedAt = new Date().toISOString();
    if (DEMO) return;
    localStorage.setItem(K_DATA, JSON.stringify(S.data));
    if (!(opts && opts.local)) afterChange();
  }
  function demoData() {
    const f = { symbol: '0331418A', type: 'fund', isin: 'JP90C000H1T1', name: 'eMAXIS Slim 全世界株式(オール・カントリー)' };
    return { v: 1, updatedAt: null, assets: { '0331418A': f, VOO: { symbol: 'VOO', type: 'us', name: 'VOO' }, AAPL: { symbol: 'AAPL', type: 'us', name: 'AAPL' }, 'BTC-USD': { symbol: 'BTC-USD', type: 'crypto', name: 'Bitcoin（BTC）' } },
      entries: [
        { id: 'd1', kind: 'plan', symbol: '0331418A', account: 'nisa_t', amount: 100000, day: 8, start: '2024-01', end: null, lag: 1, fee: 0, unitsNow: null },
        { id: 'd2', kind: 'plan', symbol: '0331418A', account: 'ideco', amount: 23000, day: 26, start: '2021-04', end: null, lag: 12, fee: 171, unitsNow: null },
        { id: 'd3', kind: 'lot', symbol: 'VOO', account: 'tokutei', date: '2022-06-15', qty: 20, price: null, fx: null },
        { id: 'd4', kind: 'lot', symbol: 'AAPL', account: 'nisa_g', date: '2024-03-01', qty: 30, price: 179.66, fx: 150.1 },
        { id: 'd5', kind: 'lot', symbol: 'BTC-USD', account: 'crypto', date: '2023-10-02', qty: 0.15, amount: 620000, price: null, fx: null },
        { id: 'd6', kind: 'sell', symbol: 'AAPL', account: 'nisa_g', date: '2025-06-02', qty: 10, price: null, fx: null, amount: null }],
      pfunds: { p1: { id: 'p1', name: 'デモ・バイアウト1号ファンド', cur: 'JPY', commitment: 10000000 }, p2: { id: 'p2', name: 'Demo Growth Fund II', cur: 'USD', commitment: 100000 } },
      pfTx: [
        { id: 't1', fund: 'p1', kind: 'call', date: '2022-04-15', amount: 3000000, fx: null }, { id: 't2', fund: 'p1', kind: 'call', date: '2023-06-20', amount: 2500000, fx: null },
        { id: 't3', fund: 'p1', kind: 'nav', date: '2023-12-31', amount: 6100000, fx: null }, { id: 't4', fund: 'p1', kind: 'call', date: '2024-09-10', amount: 2000000, fx: null },
        { id: 't5', fund: 'p1', kind: 'dist', date: '2025-03-25', amount: 1800000, fx: null }, { id: 't6', fund: 'p1', kind: 'nav', date: '2025-09-30', amount: 8400000, fx: null },
        { id: 't7', fund: 'p2', kind: 'call', date: '2024-02-01', amount: 30000, fx: null }, { id: 't8', fund: 'p2', kind: 'call', date: '2025-05-12', amount: 25000, fx: 146.2 },
        { id: 't9', fund: 'p2', kind: 'nav', date: '2025-06-30', amount: 61000, fx: null },
        { id: 't10', fund: 'p1', part: 'carry', kind: 'dist', date: '2025-03-25', amount: 300000, fx: null }, { id: 't11', fund: 'p1', part: 'carry', kind: 'nav', date: '2025-09-30', amount: 1200000, fx: null }] };
  }

  // ---------- 表示ヘルパ ----------
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const yen = (n) => (n == null || !isFinite(n) ? '—' : '¥' + Math.round(n).toLocaleString('ja-JP'));
  const sYen = (n) => (n == null || !isFinite(n) ? '—' : (n >= 0 ? '+' : '−') + '¥' + Math.abs(Math.round(n)).toLocaleString('ja-JP'));
  const sPct = (r, d) => (r == null || !isFinite(r) ? '—' : (r >= 0 ? '+' : '−') + Math.abs(r * 100).toFixed(d == null ? 1 : d) + '%');
  const cls = (n) => (n == null || !isFinite(n) || n === 0 ? '' : n > 0 ? 'up' : 'down');
  const num = (n, d) => (n == null ? '—' : n.toLocaleString('ja-JP', { maximumFractionDigits: d == null ? 2 : d }));
  const axisYen = (v) => { const a = Math.abs(v); return a >= 1e8 ? (v / 1e8).toFixed(a >= 1e9 ? 0 : 1) + '億' : a >= 1e4 ? Math.round(v / 1e4).toLocaleString() + '万' : Math.round(v).toLocaleString(); };
  const md = (d) => (d ? (+d.slice(5, 7)) + '/' + (+d.slice(8, 10)) : '—');
  const cssVar = (v) => `var(${v})`;
  const unitLabel = (a) => (a.type === 'fund' ? '口' : a.type === 'crypto' ? ' ' + a.symbol.split('-')[0] : '株');
  const qd = (a) => (a.type === 'fund' ? 0 : a.type === 'crypto' ? 8 : 4); // 数量の表示桁
  const native = (a, v) => (v == null ? '—' : L.isUsd(a) ? '$' + num(v, v < 10 ? 4 : 2) : num(v, 0) + '円');
  // 表示通貨（円／ドル）に従う金額表示。計算は logic.js 側（ctx.cur）
  const usd = (n) => '$' + Math.abs(Math.round(n)).toLocaleString('en-US');
  const money = (n) => (S.cur !== 'USD' ? yen(n) : n == null || !isFinite(n) ? '—' : (n < 0 ? '−' : '') + usd(n));
  const sMoney = (n) => (S.cur !== 'USD' ? sYen(n) : n == null || !isFinite(n) ? '—' : (n >= 0 ? '+' : '−') + usd(n));
  const axisMoney = (v) => { if (S.cur !== 'USD') return axisYen(v); const a = Math.abs(v); return '$' + (a >= 1e6 ? (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M' : a >= 1e3 ? Math.round(v / 1e3).toLocaleString() + 'K' : Math.round(v)); };
  // 通貨を指定した金額表示（ファンド通貨建ての表示用）
  const cMoney = (cur, n) => (n == null || !isFinite(n) ? '—' : cur === 'USD' ? (n < 0 ? '−' : '') + usd(n) : yen(n));
  const mult = (x) => (x == null || !isFinite(x) ? '—' : x.toFixed(2) + 'x');
  const PF_KIND = { call: '払込', dist: '分配', nav: 'NAV（評価額）' };
  const CUR_LABEL = { JPY: '円建て', USD: '米ドル建て' };
  const pfList = () => Object.keys(S.data.pfunds).map((k) => S.data.pfunds[k]);
  const PF_CARRY = { nav: 'キャリー見込み額', dist: 'キャリー受取' };
  const isCarry = (t) => t.part === 'carry';
  const kindLabel = (t) => (isCarry(t) ? PF_CARRY[t.kind] : PF_KIND[t.kind]);
  /** part: 'eq'=出資分のみ／'carry'=キャリー分のみ／省略=両方 */
  const pfTxOf = (id, part) => S.data.pfTx.filter((t) => t.fund === id && (part == null || isCarry(t) === (part === 'carry')));
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  let toastTimer;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2600);
  }
  const parseNum = (s) => { if (s == null) return null; s = String(s).replace(/[,，\s¥$円]/g, ''); if (s === '') return null; const n = Number(s); return isFinite(n) ? n : NaN; };

  // ---------- 計算コンテキスト ----------
  function ctx() {
    return { prices: S.prices, fx: (S.prices.USDJPY && S.prices.USDJPY.rows) || [], today: L.localToday(), cur: S.cur };
  }
  const usedSymbols = () => Array.from(new Set(S.data.entries.map((e) => e.symbol)));

  // ---------- 同期 ----------
  async function loadCache() {
    const all = await Sync.cacheAll();
    for (const k in all) {
      if (k.startsWith('p:')) S.prices[k.slice(2)] = all[k];
      else if (k === 'status') S.status = all[k];
      else if (k === 'index') S.index = all[k];
    }
  }
  async function refresh(manual) {
    if (!Sync.configured() || S.busy) { if (manual && !Sync.configured()) toast('設定でGitHub接続を登録してください'); return; }
    S.busy = true; S.lastError = null;
    try {
      const st = await Sync.getJson('status.json');
      if (st) { S.status = st; Sync.cacheSet('status', st); }
      const want = usedSymbols();
      want.push('USDJPY'); // ドル建て表示・米ドル建て資産の換算に常に使う
      await Promise.all(want.map(async (sym) => {
        const info = st && st.symbols && st.symbols[sym];
        const sig = info ? [info.last, info.close, info.n].join('|') : null;
        const have = S.prices[sym];
        if (!info && have) return;
        if (have && have.sig === sig) return;
        const p = await Sync.getJson('prices/' + sym + '.json');
        if (!p) return;
        p.sig = sig; S.prices[sym] = p; Sync.cacheSet('p:' + sym, p);
        const a = S.data.assets[sym];
        if (a && a.type === 'us' && p.name && p.name !== sym && a.name !== p.name) { a.name = p.name; if (!DEMO) localStorage.setItem(K_DATA, JSON.stringify(S.data)); }
      }));
      if (!S.index || !st || S.index.updated !== st.index_updated) {
        const idx = await Sync.getJson('funds_index.json');
        if (idx) { S.index = idx; Sync.cacheSet('index', idx); }
      }
      if (!DEMO && !Sync.readOnly()) { await syncWatchlist(); await checkCloud(); }
      if (manual) toast('最新の時価を読み込みました');
    } catch (e) {
      S.lastError = e.message; toast(e.message, 5000);
    } finally { S.busy = false; render(); }
  }
  /** 「更新」ボタン: データrepoの取得ワークフローを起動し、完了（status.json の更新）を待って読み込む。
      定時の自動取得はしない（RF指示 2026-11-29）。 */
  async function fetchNow() {
    if (S.busy) return;
    if (!Sync.configured()) return toast('設定でGitHub接続を登録してください');
    if (DEMO || Sync.readOnly()) return refresh(true);
    S.busy = true; S.fetching = true; S.lastError = null; render();
    const t0 = Date.now();
    let err = null;
    try {
      const before = ((await Sync.getJson('status.json')) || {}).updated || '';
      await Sync.dispatch(WORKFLOW);
      let fresh = false;
      while (!fresh && Date.now() - t0 < FETCH_TIMEOUT) {
        await new Promise((ok) => setTimeout(ok, 4000));
        const st = await Sync.getJson('status.json').catch(() => null);
        fresh = !!(st && st.updated && st.updated > before);
      }
      if (!fresh) err = '時価の取得に時間がかかっています。1分ほど待って、もう一度「更新」を押してください。';
    } catch (e) { err = e.message; }
    S.busy = false; S.fetching = false;
    await refresh(false); // 取得できた分（失敗時は既存の価格）を読み込む
    if (err) { S.lastError = err; toast(err, 6000); render(); }
    else if (!S.lastError) toast(`最新の時価を取得しました（${Math.round((Date.now() - t0) / 1000)}秒）`);
  }
  function desiredWatchlist() {
    return { symbols: usedSymbols().sort().map((s) => { const a = S.data.assets[s]; const o = { symbol: a.symbol, type: a.type }; if (a.isin) o.isin = a.isin; if (a.type !== 'us') o.name = a.name; return o; }) };
  }
  /** 保有銘柄の一覧をデータrepoへ反映（pushでActionsが価格を取得する） */
  async function syncWatchlist() {
    const want = desiredWatchlist();
    const cur = await Sync.getJson('watchlist.json');
    const key = (w) => JSON.stringify(((w && w.symbols) || []).map((s) => [s.symbol, s.type, s.isin || '']).sort());
    if (key(cur) === key(want)) return false;
    await Sync.putText('watchlist.json', JSON.stringify(want) + '\n', 'watchlist: update');
    return true;
  }
  let changeTimer;
  function afterChange() {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(async () => {
      if (!Sync.configured() || Sync.readOnly()) return;
      try {
        const pushed = await syncWatchlist();
        if (pushed) toast('銘柄一覧を更新しました。新しい銘柄の時価は1〜2分後に「更新」で反映されます', 5000);
        await backupNow(true);
      } catch (e) { S.lastError = e.message; toast(e.message, 5000); }
    }, 1200);
  }
  async function backupNow(silent) {
    if (!S.settings.pass) { if (!silent) toast('バックアップ用パスフレーズが未設定です'); return; }
    const env = await Sync.encrypt(S.settings.pass, JSON.stringify(S.data));
    env.updatedAt = S.data.updatedAt;
    await Sync.putText('backup.enc.json', JSON.stringify(env) + '\n', 'backup');
    if (!silent) toast('クラウドへバックアップしました');
  }
  async function restoreCloud(auto) {
    const env = await Sync.getJson('backup.enc.json');
    if (!env) { if (!auto) toast('クラウドにバックアップがありません'); return false; }
    const d = JSON.parse(await Sync.decrypt(S.settings.pass, env));
    if (!d || !Array.isArray(d.entries)) throw new Error('バックアップの形式が不正');
    S.data = norm(d); localStorage.setItem(K_DATA, JSON.stringify(S.data));
    return true;
  }
  /** 別端末で更新されたバックアップがあれば取り込む（端末が空なら自動、そうでなければ確認） */
  async function checkCloud() {
    if (!S.settings.pass) return;
    const env = await Sync.getJson('backup.enc.json');
    if (!env || !env.updatedAt) return;
    const local = S.data.updatedAt || '';
    if (env.updatedAt <= local) return;
    if (dataCount() && !confirm('クラウドに、この端末より新しいデータがあります。取り込みますか？\n（この端末の現在のデータは置き換えられます）')) return;
    await restoreCloud(true);
    toast('クラウドのデータを取り込みました');
    setTimeout(() => refresh(false), 50);
  }

  // ---------- 画面: ダッシュボード ----------
  function statusBanner(c) {
    const out = [];
    if (!Sync.configured()) out.push('時価の取得が未設定です。<a class="link" href="#/settings">設定</a>でGitHub接続を登録してください。');
    if (S.lastError) out.push('同期エラー: ' + esc(S.lastError));
    const st = S.status;
    if (st) {
      const bad = usedSymbols().filter((s) => st.symbols[s] && !st.symbols[s].ok);
      if (bad.length) out.push('取得に失敗している銘柄: ' + bad.map(esc).join('、') + '（直近の取得済み価格で表示。詳細は設定）');
    }
    const noPrice = usedSymbols().filter((s) => !S.prices[s]);
    if (noPrice.length && Sync.configured()) out.push('価格をまだ取得できていない銘柄: ' + noPrice.map(esc).join('、') + '（登録直後は1〜2分後に「更新」）');
    const ev = S.events || [];
    const unres = ev.filter((e) => e.unresolved && !e.sell).length;
    if (unres && !noPrice.length) out.push(`購入日の価格がなく取得額を計算できない入力が ${unres} 件あります（単価を手入力してください）。`);
    const badSell = ev.filter((e) => e.unresolved && e.sell);
    if (badSell.length) out.push(`集計に反映できていない売却が ${badSell.length} 件あります（${esc(Array.from(new Set(badSell.map((e) => e.reason))).join('・'))}）。銘柄: ${Array.from(new Set(badSell.map((e) => e.symbol))).map(esc).join('、')}`);
    return out.map((t) => `<div class="banner">${t}</div>`).join('');
  }
  function priceAsOf() {
    const ds = usedSymbols().map((s) => S.prices[s] && S.prices[s].rows.length && S.prices[s].rows[S.prices[s].rows.length - 1][0]).filter(Boolean).sort();
    if (!ds.length) return '';
    return ds[0] === ds[ds.length - 1] ? `${md(ds[0])} 終値` : `${md(ds[0])}〜${md(ds[ds.length - 1])} 終値`;
  }
  function viewHome() {
    const c = ctx(), A = S.data.assets;
    const hasIdeco = S.data.entries.some((e) => e.account === 'ideco');
    const hide = S.hideIdeco && hasIdeco; // iDeCoを集計から外す（銘柄詳細には影響しない）
    const ents = hide ? S.data.entries.filter((e) => e.account !== 'ideco') : S.data.entries;
    const ev = S.events = L.expandAll(c, A, S.data.entries).filter((e) => !hide || e.account !== 'ideco');
    if (!S.data.entries.length) {
      return `<h1>資産ダッシュボード</h1>${statusBanner(c)}<div class="card"><p style="margin-top:0">まだ資産が登録されていません。</p>
        <p class="muted small">銘柄・購入日・数量・単価、または毎月の積立額を入力すると、時価・損益・IRRを自動計算します。</p>
        <a class="btn" href="#/add">最初の資産を登録</a></div>
        ${pfList().length ? `<div class="row" style="margin-bottom:10px"><div class="chips"><button class="chip" data-cur="JPY" aria-pressed="${S.cur !== 'USD'}">円</button><button class="chip" data-cur="USD" aria-pressed="${S.cur === 'USD'}">ドル</button></div></div>` : ''}
        ${pfCard(c)}`;
    }
    const tot = L.summarize(c, A, ev);
    const hasFunds = pfList().length > 0, hideF = S.hideFunds && hasFunds; // ファンド出資を集計から外す（ファンド出資カードには影響しない）
    const pb = L.pfValueTotal(c, hideF ? [] : pfList(), S.data.pfTx.filter((x) => !isCarry(x))); // ファンド出資（出資分）は評価額（NAV）で合計に加える
    const allCost = tot.cost + pb.cost, allPnl = tot.pnl + pb.pnl, allPct = allCost > 0 ? allPnl / allCost : null;
    const syms = Array.from(new Set(ents.map((e) => e.symbol))).map((s) => ({ a: A[s], s: L.summarize(c, A, ev.filter((e) => e.symbol === s)), accs: Array.from(new Set(ents.filter((e) => e.symbol === s).map((e) => e.account))) }))
      .sort((x, y) => y.s.value - x.s.value);
    const groups = S.allocBy === 'account'
      ? ACCOUNTS.map((ac) => ({ label: ac.label, value: L.summarize(c, A, ev.filter((e) => e.account === ac.id)).value })).filter((g) => g.value > 0)
      : syms.map((x) => ({ label: x.a.name, value: x.s.value })).filter((g) => g.value > 0);
    if (S.allocBy === 'account') { if (pb.value > 0) groups.push({ label: 'ファンド出資', value: pb.value }); }
    else pb.items.forEach((x) => groups.push({ label: x.fund.name, value: x.value }));
    groups.sort((x, y) => y.value - x.value);
    let alloc = groups;
    if (groups.length > SERIES.length) {
      alloc = groups.slice(0, SERIES.length - 1);
      alloc.push({ label: 'その他', value: groups.slice(SERIES.length - 1).reduce((s, g) => s + g.value, 0), other: true });
    }
    const sum = alloc.reduce((s, g) => s + g.value, 0) || 1;
    const color = (g, i) => (g.other ? 'var(--other)' : cssVar(SERIES[i]));
    return `
      <div class="row" style="margin-bottom:8px"><h1 style="margin:0">資産ダッシュボード</h1>
        <button class="chip" data-act="refresh">${S.fetching ? '取得中…（約1分）' : S.busy ? '読込中…' : '更新'}</button></div>
      ${S.status ? `<p class="tiny" style="margin:-4px 0 8px;text-align:right">時価の最終取得 ${esc(new Date(S.status.updated).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}（「更新」で今すぐ取得）</p>` : ''}
      ${statusBanner(c)}
      <div class="row" style="margin-bottom:10px">
        <div class="chips"><button class="chip" data-cur="JPY" aria-pressed="${S.cur !== 'USD'}">円</button><button class="chip" data-cur="USD" aria-pressed="${S.cur === 'USD'}">ドル</button></div>
        <div class="chips">${hasFunds ? `<button class="chip" data-act="toggle-funds" aria-pressed="${!hideF}">ファンド：${hideF ? '除く' : '含む'}</button>` : ''}${hasIdeco ? `<button class="chip" data-act="toggle-ideco" aria-pressed="${!hide}">iDeCo：${hide ? '除く' : '含む'}</button>` : ''}</div>
      </div>
      <div class="card">
        <div class="row"><span class="hero-label">評価額合計${hide || hideF ? '（' + [hide ? 'iDeCo' : '', hideF ? 'ファンド' : ''].filter(Boolean).join('・') + '除く）' : ''}${S.cur === 'USD' ? '・米ドル換算' : ''}</span><span class="tiny">${esc(priceAsOf())}</span></div>
        <div class="hero-value num">${money(tot.value + pb.value)}</div>
        ${pb.value > 0 || pb.missing ? `<div class="tiny num" style="margin-bottom:4px">うちファンド出資 ${money(pb.value)}（NAV）${pb.missing ? '・為替なしのファンドは未算入' : ''}</div>` : ''}
        <div class="num ${cls(allPnl)}" style="font-weight:600">${sMoney(allPnl)}（${sPct(allPct)}）<span class="muted small" style="font-weight:400"> 含み損益</span></div>
        ${tot.sells ? `<div class="num small ${cls(tot.realized)}" style="margin-top:2px">${sMoney(tot.realized)}<span class="muted" style="font-weight:400"> 実現損益（売却 ${tot.sells}回・受取 ${money(tot.proceeds)}）</span></div>` : ''}
        <div class="kpis">
          <div class="kpi"><div class="k">IRR（年率）</div><div class="v num ${cls(tot.irr)}">${sPct(tot.irr)}</div></div>
          <div class="kpi"><div class="k">前日比</div><div class="v num ${cls(tot.dayChange)}">${sMoney(tot.dayChange)}</div><div class="s num ${cls(tot.dayChange)}">${sPct(tot.dayPct, 2)}</div></div>
          <div class="kpi"><div class="k">投資元本</div><div class="v num">${money(allCost)}</div>${tot.pendingCost ? `<div class="s muted">約定待ち ${yen(tot.pendingCost)}</div>` : ''}</div>
        </div>
      </div>
      <div class="card">
        <div class="row"><h2 style="margin:0">評価額と投資元本の推移</h2></div>
        <div class="chips" style="margin:10px 0 2px">${RANGES.map((r) => `<button class="chip" data-range="${r[0]}" aria-pressed="${S.range === r[0]}">${r[0]}</button>`).join('')}</div>
        <div class="legend"><span><i style="border-color:var(--s1)"></i>評価額</span><span><i class="dash" style="border-color:var(--ref)"></i>投資元本</span></div>
        <div id="chart-total"></div>
      </div>
      <div class="card">
        <div class="row" style="margin-bottom:10px"><h2 style="margin:0">構成</h2>
          <div class="chips"><button class="chip" data-alloc="account" aria-pressed="${S.allocBy === 'account'}">口座別</button><button class="chip" data-alloc="symbol" aria-pressed="${S.allocBy === 'symbol'}">銘柄別</button></div></div>
        <div class="alloc-bar">${alloc.map((g, i) => `<span style="flex:${g.value / sum};background:${color(g, i)}" title="${esc(g.label)}"></span>`).join('')}</div>
        <div class="alloc-list">${alloc.map((g, i) => `<div class="row"><span><i style="background:${color(g, i)}"></i>${esc(g.label)}</span><span class="num">${money(g.value)}　<span class="muted">${(g.value / sum * 100).toFixed(1)}%</span></span></div>`).join('')}</div>
      </div>
      <div class="card">
        <h2>保有銘柄</h2>
        ${syms.map((x) => `<a class="hold" href="#/h/${encodeURIComponent(x.a.symbol)}">
          <div><div class="name">${esc(x.a.name)}</div><div>${x.accs.map((a) => `<span class="tag">${esc(ACC[a] || a)}</span>`).join('')}</div></div>
          <div class="r num"><div class="val">${x.s.sells && x.s.units === 0 ? '<span class="muted">売却済み</span>' : money(x.s.missing ? null : x.s.value)}</div>
            <div class="small ${cls(x.s.sells && x.s.units === 0 ? x.s.realized : x.s.pnl)}">${x.s.missing ? '価格未取得' : x.s.sells && x.s.units === 0 ? '実現 ' + sMoney(x.s.realized) : sMoney(x.s.pnl) + '（' + sPct(x.s.pct) + '）'}</div>
            <div class="tiny">IRR ${sPct(x.s.irr)}</div></div></a>`).join('')}
      </div>
      ${pfCard(c)}
      <p class="tiny" style="text-align:center">IRRは購入・積立を出金、現在の評価額を入金とみなした年率の内部収益率（保有30日未満は非表示）。売却は受取額を入金として反映し、投資元本は口座ごとの平均取得単価で減額。分配金・配当・税は未反映。ファンド出資（出資分）は評価額（直近NAV＋その後の払込−分配。NAV未入力は払込−分配）で評価額合計・含み損益・投資元本・構成に算入し、IRR・前日比・推移チャートには含めない。${S.cur === 'USD' ? '<br>ドル表示：投資元本は各購入日の為替、評価額は直近の為替（ECB参照レート）で換算。円建て資産は為替変動も損益に含まれます。' : ''}</p>`;
  }
  /** ファンド出資（非上場）のカード。評価額合計・損益・投資元本・構成に評価額（NAV）で算入。IRR・前日比・推移チャートには含めない */
  function pfCard(c) {
    const funds = pfList();
    if (!funds.length) return '';
    const t = L.pfTotal(c, funds, S.data.pfTx.filter((x) => !isCarry(x)));
    const hasCarry = S.data.pfTx.some(isCarry), ct = L.pfTotal(c, funds, S.data.pfTx.filter(isCarry));
    const rows = funds.map((f) => ({ f, s: L.pfSummary(c, f, pfTxOf(f.id, 'eq')), k: L.pfSummary(c, f, pfTxOf(f.id, 'carry')) })).sort((x, y) => (y.s.nav || 0) - (x.s.nav || 0));
    return `<div class="card">
        <div class="row" style="margin-bottom:6px"><h2 style="margin:0">ファンド出資（非上場）</h2><span class="tiny">${S.hideFunds ? '評価額合計から除外中' : '評価額合計に算入'}</span></div>
        <div class="hero-label">出資分の評価額（NAV）合計${S.cur === 'USD' ? '・米ドル換算' : ''}</div>
        <div class="hero-value num" style="font-size:28px">${money(t.missing ? null : t.nav)}</div>
        <div class="num ${cls(t.pnl)}" style="font-weight:600">${sMoney(t.pnl)}（${sPct(t.pct)}）<span class="muted small" style="font-weight:400"> 損益（評価額＋分配−払込）</span></div>
        <div class="kpis">
          <div class="kpi"><div class="k">IRR（年率）</div><div class="v num ${cls(t.irr)}">${sPct(t.irr)}</div></div>
          <div class="kpi"><div class="k">TVPI</div><div class="v num">${mult(t.tvpi)}</div><div class="s muted num">DPI ${mult(t.dpi)}</div></div>
          <div class="kpi"><div class="k">未払込コミットメント</div><div class="v num">${money(t.unfunded)}</div></div>
        </div>
        <div class="tiny num" style="margin:10px 0 4px">出資分：払込累計 ${money(t.called)}・分配累計 ${money(t.distributed)}</div>
        ${hasCarry ? `<div class="kpis" style="margin:10px 0 12px;padding-bottom:12px;border-bottom:1px solid var(--line)">
          <div class="kpi"><div class="k">キャリー見込み額</div><div class="v num">${money(ct.missing ? null : ct.nav)}</div><div class="s muted">未受取</div></div>
          <div class="kpi"><div class="k">キャリー受取累計</div><div class="v num">${money(ct.distributed)}</div></div>
          <div class="kpi"><div class="k">キャリー合計</div><div class="v num">${money(ct.gross)}</div><div class="s muted">出資分の成績とは別</div></div>
        </div>` : ''}
        ${rows.map((x) => `<a class="hold" href="#/pf/${encodeURIComponent(x.f.id)}">
          <div><div class="name">${esc(x.f.name)}</div><div><span class="tag">${CUR_LABEL[L.pfCur(x.f)]}</span>${x.s.count || x.k.count ? '' : '<span class="tag">未入力</span>'}</div>${x.k.count ? `<div class="tiny num" style="margin-top:3px">キャリー 見込み ${money(x.k.missing ? null : x.k.nav)}・受取 ${money(x.k.distributed)}</div>` : ''}</div>
          <div class="r num"><div class="val">${money(x.s.missing ? null : x.s.nav)}</div>
            <div class="small ${cls(x.s.pnl)}">${x.s.missing ? '為替なし' : sMoney(x.s.pnl) + '（' + sPct(x.s.pct) + '）'}</div>
            <div class="tiny">出資分 IRR ${sPct(x.s.irr)}・TVPI ${mult(x.s.tvpi)}</div></div></a>`).join('')}
        <a class="btn sec" style="margin-top:14px" href="#/pfnew">ファンドを追加</a>
      </div>`;
  }
  function cutRange(dates) {
    const days = (RANGES.find((r) => r[0] === S.range) || [0, 0])[1];
    if (!days || !dates.length) return 0;
    const from = L.addDays(dates[dates.length - 1], -days);
    const i = dates.findIndex((d) => d >= from);
    return i < 0 ? 0 : i;
  }
  function drawHome() {
    const host = $('#chart-total'); if (!host) return;
    const se = L.series(ctx(), S.data.assets, S.events || []);
    const i0 = cutRange(se.map((p) => p.date)), cut = se.slice(i0);
    Chart.lineChart(host, {
      label: '評価額と投資元本の推移', dates: cut.map((p) => p.date), fmtAxis: axisMoney, fmtTip: yen,
      series: [{ name: '評価額', color: 'var(--s1)', values: cut.map((p) => p.value), area: true },
        { name: '投資元本', color: 'var(--ref)', values: cut.map((p) => p.cost), dash: true }],
      tipExtra: (i, v) => `<br>損益 <b>${sMoney(v[0] - v[1])}</b>`,
    });
  }

  // ---------- 画面: 銘柄詳細 ----------
  function viewHolding(sym) {
    const a = S.data.assets[sym];
    const entries = S.data.entries.filter((e) => e.symbol === sym);
    if (!a || !entries.length) return `<a class="link back" href="#/">‹ 戻る</a><div class="card">この銘柄の入力はありません。</div>`;
    const c = ctx(), A = S.data.assets, p = S.prices[sym];
    const ev = L.expandAll(c, A, entries);
    const s = L.summarize(c, A, ev);
    const rows = (p && p.rows) || [];
    const last = rows[rows.length - 1], prev = rows[rows.length - 2];
    const chg = last && prev ? last[1] / prev[1] - 1 : null;
    const avg = s.units ? s.costNative / s.units * L.PER[a.type] : null;
    const accs = Array.from(new Set(entries.map((e) => e.account)));
    const st = S.status && S.status.symbols[sym];
    const perAcc = accs.length > 1 ? `<div class="card"><h2>口座別</h2>${accs.map((ac) => { const x = L.summarize(c, A, ev.filter((e) => e.account === ac)); return `<div class="hold"><div><div class="name">${esc(ACC[ac] || ac)}</div><div class="tiny num">${num(x.units, qd(a))}${unitLabel(a)}</div></div><div class="r num"><div class="val">${money(x.value)}</div><div class="small ${cls(x.pnl)}">${sMoney(x.pnl)}（${sPct(x.pct)}）</div><div class="tiny">IRR ${sPct(x.irr)}</div></div></div>`; }).join('')}</div>` : '';
    const entryHtml = entries.map((e) => {
      const mine = ev.filter((x) => x.entryId === e.id), done = L.live(mine);
      let body;
      if (e.kind === 'plan') {
        const u = done.reduce((t, x) => t + x.units, 0), pend = mine.filter((x) => x.pending).length;
        body = `<div><b>毎月積立</b> <span class="tag">${esc(ACC[e.account] || e.account)}</span></div>
          <div class="small num">${yen(e.amount)}／月・毎月${e.day}日・${esc(e.start)}〜${esc(e.end || '継続中')}</div>
          <div class="tiny num">約定 ${done.length}回・累計 ${yen(done.reduce((t, x) => t + x.cost, 0))}・${e.unitsNow != null ? '保有' : '推定'} ${num(u, qd(a))}${unitLabel(a)}${pend ? `・約定待ち ${pend}回` : ''}${e.fee ? `・手数料 ${yen(e.fee)}/月` : ''}</div>`;
      } else if (e.kind === 'sell') {
        const x = mine[0] || {};
        body = `<div><b>売却</b> <span class="tag">${esc(ACC[e.account] || e.account)}</span></div>
          <div class="small num">${esc(e.date)}・${num(e.qty, qd(a))}${unitLabel(a)}・${e.amount != null ? '受取金額 ' + yen(e.amount) : '単価 ' + (e.price != null ? native(a, e.price) : '当日終値（自動）') + (L.isUsd(a) ? '・為替 ' + (e.fx != null ? num(e.fx, 2) : '当日（自動）') : '')}</div>
          <div class="tiny num">${x.unresolved ? '<span class="down">集計に未反映：' + esc(x.reason || '') + '</span>' : '受取 ' + yen(x.proceeds) + '・取得原価 ' + yen(-x.cost) + '・実現損益 <span class="' + cls(x.realized) + '">' + sYen(x.realized) + '</span>'}</div>`;
      } else {
        const x = mine[0] || {};
        body = `<div><b>スポット購入</b> <span class="tag">${esc(ACC[e.account] || e.account)}</span></div>
          <div class="small num">${esc(e.date)}・${x.unresolved ? '数量未確定' : num(x.units, qd(a)) + unitLabel(a)}${e.qty != null && e.amount != null ? '・購入金額 ' + yen(e.amount) : '・単価 ' + (e.price != null ? native(a, e.price) : '当日終値（自動）') + (L.isUsd(a) ? '・為替 ' + (e.fx != null ? num(e.fx, 2) : '当日（自動）') : '')}</div>
          <div class="tiny num">${x.unresolved ? '価格履歴がなく取得額を計算できません（単価を入力してください）' : '取得額 ' + yen(x.cost)}</div>`;
      }
      return `<div class="entry">${body}<div class="acts"><a class="link" href="#/edit/${e.id}">編集</a><button class="link danger" data-del="${e.id}">削除</button></div></div>`;
    }).join('');
    return `
      <a class="link back" href="#/">‹ ダッシュボード</a>
      <h1 style="margin-bottom:2px">${esc(a.name)}</h1>
      <div class="tiny" style="margin-bottom:12px">${esc(a.symbol)}・${TYPE_DESC[a.type]}</div>
      ${st && !st.ok ? `<div class="banner">この銘柄の価格取得に失敗しています: ${esc(st.error)}</div>` : ''}
      ${!p ? '<div class="banner">価格をまだ取得できていません。登録直後は1〜2分後にダッシュボードの「更新」を押してください。</div>' : ''}
      <div class="card">
        <div class="row"><span class="hero-label">${PRICE_LABEL[a.type]}</span><span class="tiny">${last ? esc(last[0]) + ' 終値' : ''}</span></div>
        <div class="hero-value num" style="font-size:28px">${last ? native(a, last[1]) : '—'} <span class="small ${cls(chg)}" style="font-weight:600">${sPct(chg, 2)}</span></div>
        <div class="chips" style="margin:10px 0 2px">${RANGES.map((r) => `<button class="chip" data-range="${r[0]}" aria-pressed="${S.range === r[0]}">${r[0]}</button>`).join('')}</div>
        ${avg != null ? `<div class="legend"><span><i class="dash" style="border-color:var(--ref)"></i>平均取得単価 ${native(a, avg)}</span></div>` : ''}
        <div id="chart-price" data-sym="${esc(sym)}" data-avg="${avg == null ? '' : avg}"></div>
      </div>
      <div class="card"><div class="stats num">
        <div><div class="k">評価額</div><div class="v">${money(s.missing ? null : s.value)}</div></div>
        <div><div class="k">含み損益</div><div class="v ${cls(s.pnl)}">${s.missing ? '—' : sMoney(s.pnl)}</div><div class="small ${cls(s.pnl)}">${sPct(s.pct)}</div></div>
        <div><div class="k">IRR（年率）</div><div class="v ${cls(s.irr)}">${sPct(s.irr)}</div></div>
        <div><div class="k">前日比</div><div class="v ${cls(s.dayChange)}">${s.missing ? '—' : sMoney(s.dayChange)}</div></div>
        <div><div class="k">取得額（投資元本）${S.cur === 'USD' ? '・ドル換算' : ''}</div><div class="v">${money(s.cost)}</div></div>
        <div><div class="k">保有数量</div><div class="v">${num(s.units, qd(a))}<span class="small">${unitLabel(a)}</span></div></div>
        ${s.sells ? `<div><div class="k">実現損益（売却 ${s.sells}回）</div><div class="v ${cls(s.realized)}">${sMoney(s.realized)}</div></div>
        <div><div class="k">売却の受取額</div><div class="v">${money(s.proceeds)}</div></div>` : ''}
      </div></div>
      ${perAcc}
      <div class="card"><h2>入力内容</h2>${entryHtml}
        <a class="btn sec" style="margin-top:14px" href="#/add/${encodeURIComponent(sym)}">この銘柄に追加入力</a>
        ${s.units > 0 ? `<a class="btn sec" href="#/sell/${encodeURIComponent(sym)}">この銘柄を売却</a>` : ''}</div>`;
  }
  function drawHolding() {
    const host = $('#chart-price'); if (!host) return;
    const sym = host.dataset.sym, a = S.data.assets[sym], p = S.prices[sym];
    const rows = (p && p.rows) || [];
    const i0 = cutRange(rows.map((r) => r[0])), cut = rows.slice(i0);
    Chart.lineChart(host, {
      label: a.name + ' の価格推移', dates: cut.map((r) => r[0]),
      fmtAxis: (v) => (L.isUsd(a) ? '$' + num(v, v < 100 ? 2 : 0) : num(v, 0)), fmtTip: (v) => native(a, v),
      series: [{ name: PRICE_LABEL[a.type], color: 'var(--s1)', values: cut.map((r) => r[1]), area: true }],
      ref: host.dataset.avg ? { value: +host.dataset.avg } : null,
    });
  }

  // ---------- 画面: ファンド出資（非上場）の詳細 ----------
  function viewPf(id) {
    const f = S.data.pfunds[id];
    if (!f) return `<a class="link back" href="#/">‹ 戻る</a><div class="card">このファンドは登録されていません。</div>`;
    const c = ctx(), fc = L.pfCur(f), txs = pfTxOf(id, 'eq'), ctxs = pfTxOf(id, 'carry');
    const s = L.pfSummary(c, f, txs), n = L.pfSummary(c, f, txs, fc); // 出資分：表示通貨／ファンド通貨
    const k = L.pfSummary(c, f, ctxs), kn = L.pfSummary(c, f, ctxs, fc); // キャリー分
    const other = s.cur !== fc;
    const desc = (a) => a.map((t, i) => [t, i]).sort((x, y) => (x[0].date < y[0].date ? 1 : x[0].date > y[0].date ? -1 : y[1] - x[1])).map((x) => x[0]);
    const navNote = !txs.length ? '' : s.navDate ? (s.navEst ? `${esc(s.navDate)} のNAVに、その後の払込・分配を加減（推定）` : `${esc(s.navDate)} 時点のNAV`) : 'NAV未入力のため 払込−分配 で表示（推定）';
    const rowsOf = (a) => desc(a).map((t) => `<div class="entry"><div><b>${kindLabel(t)}</b> <span class="small num muted">${esc(t.date)}</span></div>
        <div class="small num">${cMoney(fc, t.amount)}${fc === 'USD' && t.kind !== 'nav' ? '・為替 ' + (t.fx != null ? num(t.fx, 2) : '当日（自動）') : ''}</div>
        <div class="acts"><a class="link" href="#/pftxedit/${t.id}">編集</a><button class="link danger" data-pfdel="${t.id}">削除</button></div></div>`).join('');
    const txHtml = rowsOf(txs), carryHtml = rowsOf(ctxs);
    const conv = other ? (s.cur === 'USD' ? '・米ドル換算' : '・円換算') : '';
    return `
      <a class="link back" href="#/">‹ ダッシュボード</a>
      <h1 style="margin-bottom:2px">${esc(f.name)}</h1>
      <div class="tiny" style="margin-bottom:12px">非上場ファンドへの出資・${CUR_LABEL[fc]}・評価額は手入力のNAV（ダッシュボードの評価額合計に算入）</div>
      ${s.missing || k.missing ? '<div class="banner">為替レートがない日付の入力があり、換算できません。該当の払込・分配に為替を手入力するか、「更新」で為替を取得してください。</div>' : ''}
      <div class="card">
        <div class="row"><span class="hero-label">出資分の評価額（自分の持分）${conv}</span></div>
        <div class="hero-value num" style="font-size:28px">${money(s.missing ? null : s.nav)}</div>
        <div class="num ${cls(s.pnl)}" style="font-weight:600">${sMoney(s.pnl)}（${sPct(s.pct)}）<span class="muted small" style="font-weight:400"> 損益（評価額＋分配−払込）</span></div>
        <div class="tiny" style="margin-top:4px">${navNote}</div>
        <div class="kpis">
          <div class="kpi"><div class="k">IRR（年率）</div><div class="v num ${cls(s.irr)}">${sPct(s.irr)}</div></div>
          <div class="kpi"><div class="k">TVPI</div><div class="v num">${mult(s.tvpi)}</div></div>
          <div class="kpi"><div class="k">DPI</div><div class="v num">${mult(s.dpi)}</div><div class="s muted num">RVPI ${mult(s.rvpi)}</div></div>
        </div>
      </div>
      <div class="card">
        <h2>出資分の評価額と払込累計の推移</h2>
        <div class="legend"><span><i style="border-color:var(--s1)"></i>評価額</span><span><i class="dash" style="border-color:var(--ref)"></i>払込累計</span><span><i style="border-color:var(--s3)"></i>分配累計</span></div>
        <div id="chart-pf" data-id="${esc(id)}"></div>
      </div>
      <div class="card"><div class="stats num">
        <div><div class="k">払込累計</div><div class="v">${money(s.called)}</div>${s.calledPct != null ? `<div class="small muted">コミットメントの ${(s.calledPct * 100).toFixed(1)}%</div>` : ''}</div>
        <div><div class="k">分配累計</div><div class="v">${money(s.distributed)}</div></div>
        <div><div class="k">コミットメント（出資約束額）</div><div class="v">${money(s.commitment)}</div></div>
        <div><div class="k">未払込コミットメント</div><div class="v">${money(s.unfunded)}</div></div>
      </div>${other ? `<p class="tiny" style="margin:10px 0 0">コミットメント・未払込は直近の為替で換算。払込・分配は各日の為替（手入力があればその値）で換算。</p>` : ''}</div>
      ${other ? `<div class="card"><h2>出資分・ファンド通貨建て（${fc === 'USD' ? '米ドル' : '円'}）</h2><div class="stats num">
        <div><div class="k">評価額</div><div class="v">${cMoney(fc, n.nav)}</div></div>
        <div><div class="k">IRR（年率）</div><div class="v ${cls(n.irr)}">${sPct(n.irr)}</div></div>
        <div><div class="k">TVPI</div><div class="v">${mult(n.tvpi)}</div><div class="small muted">DPI ${mult(n.dpi)}</div></div>
        <div><div class="k">払込累計／未払込</div><div class="v">${cMoney(fc, n.called)}</div><div class="small muted">未払込 ${cMoney(fc, n.unfunded)}</div></div>
      </div></div>` : ''}
      <div class="card"><h2>出資分を記録する</h2>
        <a class="btn sec" href="#/pftx/${encodeURIComponent(id)}/nav">NAV（評価額）を更新</a>
        <a class="btn sec" href="#/pftx/${encodeURIComponent(id)}/call">払込（キャピタルコール）を記録</a>
        <a class="btn sec" href="#/pftx/${encodeURIComponent(id)}/dist">分配を記録</a>
      </div>
      <div class="card"><h2>出資分の入力内容</h2>${txHtml || '<p class="muted small" style="margin:0">まだ入力がありません。最初の払込を記録してください。</p>'}</div>
      <div class="card">
        <div class="row" style="margin-bottom:10px"><h2 style="margin:0">キャリー分</h2><span class="tiny">出資分の成績（IRR・TVPI）には含めません</span></div>
        <div class="stats num">
          <div><div class="k">キャリー見込み額（未受取）${conv}</div><div class="v">${money(k.missing ? null : k.nav)}</div><div class="small muted">${k.navDate ? esc(k.navDate) + ' 時点' + (k.navEst ? '・その後の受取を控除' : '') : '未入力'}</div></div>
          <div><div class="k">キャリー受取累計</div><div class="v">${money(k.distributed)}</div></div>
          <div><div class="k">キャリー合計（見込み＋受取）</div><div class="v">${money(k.gross)}</div></div>
          ${other ? `<div><div class="k">ファンド通貨建ての合計</div><div class="v">${cMoney(fc, kn.gross)}</div><div class="small muted">見込み ${cMoney(fc, kn.nav)}・受取 ${cMoney(fc, kn.distributed)}</div></div>` : ''}
        </div>
        <a class="btn sec" style="margin-top:14px" href="#/pftx/${encodeURIComponent(id)}/nav/carry">キャリー見込み額を更新</a>
        <a class="btn sec" href="#/pftx/${encodeURIComponent(id)}/dist/carry">キャリー受取を記録</a>
        ${carryHtml ? `<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)">${carryHtml}</div>` : ''}
      </div>
      <div class="card"><div class="acts" style="display:flex;gap:14px"><a class="link" href="#/pfedit/${encodeURIComponent(id)}">ファンド情報を編集</a><button class="link danger" data-pffunddel="${esc(id)}">このファンドを削除</button></div></div>
      <p class="tiny" style="text-align:center">TVPI＝（評価額＋分配累計）÷払込累計、DPI＝分配累計÷払込累計、RVPI＝評価額÷払込累計。IRRは払込を出金、分配と現在の評価額を入金とみなした年率（初回払込から30日未満は非表示）。評価額はNAV報告の間、直近NAVにその後の払込・分配を加減した推定値。キャリー分は出資分と別に集計し、見込み額は手入力（受取を記録すると、次に更新するまで同額を差し引いて表示）。</p>`;
  }
  function drawPf() {
    const host = $('#chart-pf'); if (!host) return;
    const f = S.data.pfunds[host.dataset.id]; if (!f) return;
    const se = L.pfSeries(ctx(), f, pfTxOf(f.id, 'eq'));
    Chart.lineChart(host, {
      label: f.name + ' の評価額と払込累計の推移', dates: se.map((p) => p.date), fmtAxis: axisMoney, fmtTip: money, zeroBase: true,
      series: [{ name: '評価額', color: 'var(--s1)', values: se.map((p) => p.nav), area: true },
        { name: '払込累計', color: 'var(--ref)', values: se.map((p) => p.called), dash: true },
        { name: '分配累計', color: 'var(--s3)', values: se.map((p) => p.distributed) }],
    });
  }
  /** ファンド出資の入力フォーム（pf='fund'：ファンド情報／pf='tx'：払込・分配・NAV） */
  function newPfForm(r) {
    const s = (v) => (v == null ? '' : String(v));
    if (r.name === 'pfnew') return { pf: 'fund', id: null, name: '', pcur: 'JPY', commitment: '' };
    if (r.name === 'pfedit') { const f = S.data.pfunds[r.arg]; return f ? { pf: 'fund', id: f.id, name: f.name, pcur: L.pfCur(f), commitment: s(f.commitment) } : null; }
    if (r.name === 'pftxedit') {
      const t = S.data.pfTx.find((x) => x.id === r.arg);
      return t && S.data.pfunds[t.fund] ? { pf: 'tx', id: t.id, fund: t.fund, part: isCarry(t) ? 'carry' : '', pkind: t.kind, date: t.date, amount: s(t.amount), fx: s(t.fx) } : null;
    }
    const carry = r.arg3 === 'carry';
    if (!S.data.pfunds[r.arg] || !(carry ? PF_CARRY : PF_KIND)[r.arg2]) return null;
    return { pf: 'tx', id: null, fund: r.arg, part: carry ? 'carry' : '', pkind: r.arg2, date: L.localToday(), amount: '', fx: '' };
  }
  function viewPfForm() {
    const f = S.form;
    const seg = (name, opts) => `<div class="seg">${opts.map((o) => `<button type="button" data-seg="${name}" data-val="${o[0]}" aria-pressed="${f[name] === o[0]}">${o[1]}</button>`).join('')}</div>`;
    const inp = (name, label, attrs, hint) => `<label class="f"><span>${label}</span><input data-f="${name}" value="${esc(f[name])}" ${attrs || 'type="text" inputmode="decimal"'}>${hint ? `<span class="hint">${hint}</span>` : ''}</label>`;
    if (f.pf === 'fund') {
      const locked = f.id && pfTxOf(f.id).length > 0;
      const unit = f.pcur === 'USD' ? '米ドル' : '円';
      return `
      <a class="link back" href="${f.id ? '#/pf/' + encodeURIComponent(f.id) : '#/add'}">‹ 戻る</a>
      <h1>${f.id ? 'ファンド情報の編集' : 'ファンド出資の登録'}</h1>
      <div class="card">
        ${inp('name', 'ファンド名', 'type="text" autocomplete="off" placeholder="例: ○○1号投資事業有限責任組合"', 'この端末内（と暗号化バックアップ）にのみ保存します。')}
        <div class="flabel">ファンドの通貨</div>
        ${locked ? `<div class="picked">${CUR_LABEL[f.pcur]}<div class="tiny">入力済みの払込・分配・NAVがあるため変更できません。</div></div>` : seg('pcur', [['JPY', '円建て'], ['USD', '米ドル建て']])}
        ${inp('commitment', `コミットメント（出資約束額・${unit}・任意）`, null, '入力すると未払込コミットメント（今後の払込見込み）を表示します。')}
        <button class="btn" data-act="pf-save">${f.id ? '変更を保存' : '登録'}</button>
      </div>
      ${f.id ? '' : '<p class="tiny">非上場ファンド（PE・VC等）への出資を記録します。時価は自動取得できないため、運用報告書のNAV（自分の持分の評価額）を手入力します。登録後、払込・分配・NAVを記録してください。</p>'}`;
    }
    const fund = S.data.pfunds[f.fund], fc = L.pfCur(fund), unit = fc === 'USD' ? '米ドル' : '円';
    const carry = f.part === 'carry';
    const st = L.pfState(pfTxOf(f.fund, 'eq').filter((t) => t.id !== f.id), L.localToday());
    const amountLabel = carry ? { nav: `キャリー見込み額・未受取分（${unit}）`, dist: `キャリー受取額（${unit}）` }[f.pkind]
      : { call: `払込額（${unit}）`, dist: `分配額（${unit}）`, nav: `評価額・自分の持分のNAV（${unit}）` }[f.pkind];
    const amountHint = carry ? {
      nav: '基準日時点で、まだ受け取っていないキャリーの見込み額（自分の取り分）。受取済みの分は含めません。見込みがなければ0。',
      dist: '実際に受け取ったキャリーの額。記録すると、次に見込み額を更新するまで、見込み額から同額を差し引いて表示します。' }[f.pkind] : {
      call: 'キャピタルコールで実際に払い込んだ額（管理報酬・設立費用の払込も含める）。' + (fund.commitment != null ? `未払込の残り: ${cMoney(fc, Math.max(0, fund.commitment - st.called))}` : ''),
      dist: '受け取った分配額（元本の返還と利益の分配の合計・源泉税控除前後はどちらかに統一）。',
      nav: '運用報告書の基準日時点の、自分の持分の評価額。基準日までの払込・分配は反映済みの数字を入れます。' }[f.pkind];
    return `
      <a class="link back" href="#/pf/${encodeURIComponent(f.fund)}">‹ 戻る</a>
      <h1>${f.id ? (carry ? PF_CARRY : PF_KIND)[f.pkind] + 'の編集' : carry ? { nav: 'キャリー見込み額の更新', dist: 'キャリー受取の記録' }[f.pkind] : { call: '払込の記録', dist: '分配の記録', nav: 'NAV（評価額）の更新' }[f.pkind]}</h1>
      <div class="card">
        <div class="picked"><div style="font-weight:600">${esc(fund.name)}</div><div class="tiny">${CUR_LABEL[fc]}・${carry ? 'キャリー分' : '出資分'}</div></div>
        ${f.id ? '' : carry ? seg('pkind', [['nav', '見込み額'], ['dist', '受取']]) : seg('pkind', [['nav', 'NAV'], ['call', '払込'], ['dist', '分配']])}
        ${inp('date', f.pkind === 'nav' ? '基準日' : f.pkind === 'call' ? '払込日' : carry ? '受取日' : '分配日', 'type="date"')}
        ${inp('amount', amountLabel, null, amountHint)}
        ${fc === 'USD' && f.pkind !== 'nav' ? inp('fx', '為替（円/ドル・任意）', null, '実際の送金・着金レートを入れると円換算が正確です。空欄ならその日の参照レートを自動適用します。') : ''}
        <button class="btn" data-act="pf-save">${f.id ? '変更を保存' : '記録'}</button>
      </div>`;
  }
  function savePfForm() {
    readForm();
    const f = S.form;
    if (f.pf === 'fund') {
      const name = (f.name || '').trim();
      if (!name) return toast('ファンド名を入力してください');
      const cm = parseNum(f.commitment);
      if (Number.isNaN(cm) || (cm != null && cm <= 0)) return toast('コミットメントを正しく入力してください（未定なら空欄）');
      const id = f.id || 'pf' + newId();
      const old = S.data.pfunds[id];
      S.data.pfunds[id] = { id, name, cur: old && pfTxOf(id).length ? L.pfCur(old) : f.pcur === 'USD' ? 'USD' : 'JPY', commitment: cm };
      saveData(); S.form = null;
      toast(f.id ? '変更を保存しました' : '登録しました。払込・NAVを記録してください', 3500);
      location.hash = '#/pf/' + encodeURIComponent(id);
      return;
    }
    const fund = S.data.pfunds[f.fund];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date) || f.date > L.localToday()) return toast('日付を正しく入力してください（未来日は不可）');
    const amount = parseNum(f.amount);
    if (amount == null || Number.isNaN(amount) || amount < 0 || (amount === 0 && f.pkind !== 'nav')) return toast('金額を正しく入力してください');
    let fx = null;
    if (L.pfCur(fund) === 'USD' && f.pkind !== 'nav') {
      fx = parseNum(f.fx);
      if (Number.isNaN(fx) || (fx != null && fx <= 0)) return toast('為替を正しく入力してください（空欄なら自動）');
    }
    if (f.part === 'carry' && !PF_CARRY[f.pkind]) return toast('キャリー分は見込み額と受取のみ記録できます');
    const t = { id: f.id || newId(), fund: f.fund, kind: f.pkind, date: f.date, amount, fx };
    if (f.part === 'carry') t.part = 'carry';
    if (f.id) S.data.pfTx = S.data.pfTx.map((x) => (x.id === f.id ? t : x)); else S.data.pfTx.push(t);
    saveData(); S.form = null;
    toast(f.id ? '変更を保存しました' : '記録しました');
    location.hash = '#/pf/' + encodeURIComponent(f.fund);
  }

  // ---------- 画面: 入力 ----------
  function newForm(sym, entry, sell) {
    const a = sym ? S.data.assets[sym] : null;
    const f = { id: null, type: a ? a.type : 'fund', asset: a || null, ticker: '', account: 'nisa_t', kind: 'plan', unit: 'qty',
      date: L.localToday(), qty: '', amount: '', price: '', fx: '',
      pAmount: '', day: '1', start: L.localToday().slice(0, 7), end: '', lag: '', fee: '', unitsNow: '' };
    if (entry) {
      const s = (v) => (v == null ? '' : String(v));
      Object.assign(f, { id: entry.id, type: S.data.assets[entry.symbol].type, asset: S.data.assets[entry.symbol], account: entry.account, kind: entry.kind });
      if (entry.kind !== 'plan') Object.assign(f, { date: entry.date, unit: entry.qty != null ? 'qty' : 'amount', qty: s(entry.qty), amount: s(entry.amount), price: s(entry.price), fx: s(entry.fx) });
      else Object.assign(f, { pAmount: s(entry.amount), day: s(entry.day), start: entry.start, end: entry.end || '', lag: s(entry.lag), fee: s(entry.fee), unitsNow: s(entry.unitsNow) });
    } else if (a && a.type !== 'fund') { f.kind = 'lot'; if (a.type === 'crypto') f.account = 'crypto'; }
    if (!entry && a) { // 既存銘柄：直近に使った口座を既定に
      const own = S.data.entries.filter((e) => e.symbol === a.symbol);
      if (own.length) f.account = own[own.length - 1].account;
      if (sell) f.kind = 'sell';
    }
    return f;
  }
  /** 売却フォーム用：その口座の現在の保有数量（編集中の売却自身は除く） */
  function heldUnits(f) {
    if (!f.asset || !S.data.assets[f.asset.symbol]) return 0;
    const ents = S.data.entries.filter((e) => e.symbol === f.asset.symbol && e.account === f.account && e.id !== f.id);
    return L.live(L.expandAll(ctx(), S.data.assets, ents)).reduce((t, e) => t + e.units, 0);
  }
  const planDefaults = (acc) => (acc === 'ideco' ? { lag: 12, fee: 171 } : { lag: 1, fee: 0 });
  function readForm() {
    const f = S.form; if (!f) return;
    document.querySelectorAll('[data-f]').forEach((el) => { f[el.dataset.f] = el.value; });
  }
  function viewForm() {
    const f = S.form, isFund = f.type === 'fund', isCrypto = f.type === 'crypto', d = planDefaults(f.account);
    const seg = (name, opts) => `<div class="seg">${opts.map((o) => `<button type="button" data-seg="${name}" data-val="${o[0]}" aria-pressed="${f[name] === o[0]}">${o[1]}</button>`).join('')}</div>`;
    const inp = (name, label, attrs, hint) => `<label class="f"><span>${label}</span><input data-f="${name}" value="${esc(f[name])}" ${attrs || 'type="text" inputmode="decimal"'}>${hint ? `<span class="hint">${hint}</span>` : ''}</label>`;
    let assetUi;
    if (f.id || f.asset) {
      assetUi = `<div class="picked"><div style="font-weight:600">${esc(f.asset.name)}</div><div class="tiny">${esc(f.asset.symbol)}</div>${f.id ? '' : '<button type="button" class="link" data-act="unpick" style="margin-top:4px">銘柄を選び直す</button>'}</div>`;
    } else if (isFund) {
      assetUi = `<label class="f"><span>銘柄（ファンド名で検索）</span><input type="search" id="fund-q" placeholder="例: slim 全世界" autocomplete="off" autocapitalize="off">
        <span class="hint">${S.index ? `投資信託協会の一覧 ${S.index.funds.length.toLocaleString()} 本から検索（スペース区切りでAND）` : '投信一覧が未取得です。設定でGitHub接続を登録し「更新」してください。'}</span>
        <div class="results" id="fund-r"></div></label>`;
    } else if (isCrypto) {
      assetUi = `<div class="flabel">銘柄（よく使うものから選ぶか、下に入力）</div>
        <div class="chips" style="margin-bottom:10px">${COINS.map((c) => `<button type="button" class="chip" data-coin="${c[0]}" aria-pressed="${(f.ticker || '').toUpperCase() === c[0]}">${c[0]}</button>`).join('')}</div>`
        + inp('ticker', 'ティッカー', 'type="text" autocapitalize="characters" autocomplete="off" placeholder="例: BTC"', 'Coinbaseで米ドル建ての取扱いがある銘柄に対応。価格は登録後に取得します。以降は「更新」を押した時に取得します。');
    } else {
      assetUi = inp('ticker', 'ティッカー', 'type="text" autocapitalize="characters" autocomplete="off" placeholder="例: VOO"', '米国市場のティッカー（NYSE・NASDAQ）。価格は登録後に取得します。以降は「更新」を押した時に取得します。');
    }
    const lotUi = isCrypto ? `
      ${inp('date', '購入日', 'type="date"')}
      ${inp('qty', '購入数量（例: 0.05）')}
      ${inp('amount', '購入金額（円・任意）', null, '取引所の約定金額（手数料込み）を入れると正確です。空欄なら購入日の終値×為替を自動適用します。')}` : `
      ${inp('date', '購入日', 'type="date"')}
      ${isFund ? seg('unit', [['qty', '口数で入力'], ['amount', '金額で入力']]) : ''}
      ${isFund && f.unit === 'amount' ? inp('amount', '購入金額（円）', null, '口数は「金額 ÷ 基準価額」で計算します。')
        : inp('qty', isFund ? '購入口数' : '購入株数')}
      ${inp('price', isFund ? '購入単価（基準価額・1万口あたり・円）' : '購入単価（米ドル）', null, '空欄なら購入日の終値を自動適用します。')}
      ${isFund ? '' : inp('fx', '購入時の為替（円/ドル）', null, '空欄なら購入日の参照レートを自動適用します。')}`;
    const uWord = isFund ? '口数' : isCrypto ? '数量' : '株数';
    let sellUi = '';
    if (f.kind === 'sell') {
      const held = heldUnits(f), hasFix = f.asset && S.data.entries.some((e) => e.kind === 'plan' && e.symbol === f.asset.symbol && e.account === f.account && e.unitsNow != null);
      sellUi = `
      ${inp('date', '売却日', 'type="date"')}
      ${inp('qty', '売却' + uWord, null, f.asset ? `この口座の保有: ${num(held, qd(f.asset))}${unitLabel(f.asset)}${held > 0 ? ` <button type="button" class="link" data-act="sell-all" data-val="${held}">全部売却</button>` : ''}` : '')}
      ${inp('amount', '受取金額（円・任意）', null, '証券会社・取引所の受渡金額を入れると正確です（入力した金額をそのまま使います）。空欄なら下の単価で計算します。')}
      ${isCrypto ? '' : inp('price', isFund ? '売却単価（基準価額・1万口あたり・円）' : '売却単価（米ドル）', null, '空欄なら売却日の終値を自動適用します。')}
      ${f.type === 'us' ? inp('fx', '売却時の為替（円/ドル）', null, '空欄なら売却日の参照レートを自動適用します。') : ''}
      ${hasFix ? '<p class="tiny">この口座の積立に「現在の保有数量（補正用）」が入っています。補正値は売却前の数量として扱われるため、売却後の数量に書き換えないでください。</p>' : ''}`;
    }
    const planUi = `
      ${inp('pAmount', '毎月の入金額（円）')}
      <div class="two">${inp('day', '引落日（毎月）', 'type="text" inputmode="numeric"', '1〜31。月末は31。')}${inp('start', '開始年月', 'type="month"')}</div>
      <div class="two">${inp('end', '終了年月（任意）', 'type="month"', '継続中は空欄。')}${inp('lag', '約定までの営業日数', `type="text" inputmode="numeric" placeholder="${d.lag}"`, `空欄は${d.lag}。`)}</div>
      ${inp('fee', '毎月の手数料（円・任意）', `type="text" inputmode="decimal" placeholder="${d.fee}"`, f.account === 'iDeCo' || f.account === 'ideco' ? '空欄は171円（国民年金基金連合会105円＋信託銀行66円の標準額）。金融機関により異なります。' : '入金額から差し引いて買付額を計算します。')}
      ${inp('unitsNow', `現在の保有${isFund ? '口数' : isCrypto ? '数量' : '株数'}（任意・補正用）`, null, '証券口座に表示される実際の数量を入れると、推定値の代わりにそれで評価します。')}`;
    return `
      ${f.id || (f.asset && S.data.assets[f.asset.symbol]) ? `<a class="link back" href="#/h/${encodeURIComponent(f.asset.symbol)}">‹ 戻る</a>` : ''}
      <h1>${f.id ? '入力の編集' : f.kind === 'sell' ? '売却の入力' : '資産の入力'}</h1>
      <div class="card">
        ${f.id || f.asset ? '' : seg('type', [['fund', '投資信託'], ['us', '米国株・ETF'], ['crypto', '暗号資産']])}
        ${assetUi}
        <label class="f"><span>口座</span><select data-f="account" data-rerender="1">${ACCOUNTS.map((a) => `<option value="${a.id}" ${f.account === a.id ? 'selected' : ''}>${a.label}</option>`).join('')}</select></label>
        ${f.id ? '' : seg('kind', [['plan', '毎月積立'], ['lot', 'スポット購入'], ['sell', '売却']])}
        ${f.kind === 'plan' ? planUi : f.kind === 'sell' ? sellUi : lotUi}
        <button class="btn" data-act="save">${f.id ? '変更を保存' : '登録'}</button>
      </div>
      ${f.id || f.asset ? '' : `<div class="card"><h2>ファンド出資（非上場）</h2>
        <p class="muted small" style="margin-top:0">PE・VC等の非上場ファンドへの出資。出資分（払込・分配・NAV）とキャリー分（見込み額・受取）を分けて記録し、出資分のIRR・TVPI・未払込コミットメントを表示します。</p>
        ${pfList().map((p) => `<a class="hold" href="#/pf/${encodeURIComponent(p.id)}"><div><div class="name">${esc(p.name)}</div></div><div class="r"><span class="link">記録する ›</span></div></a>`).join('')}
        <a class="btn sec" style="margin-top:14px" href="#/pfnew">ファンドを追加</a></div>`}`;
  }
  function searchFunds(q) {
    const box = $('#fund-r'); if (!box) return;
    const terms = q.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length || !S.index) { box.innerHTML = ''; return; }
    const hits = [];
    for (const r of S.index.funds) {
      const hay = (r[2] + ' ' + r[0]).toLowerCase().replace(/\s+/g, '');
      if (terms.every((t) => hay.includes(t))) { hits.push(r); if (hits.length >= 40) break; }
    }
    box.innerHTML = hits.length ? hits.map((r) => `<button type="button" data-fund="${esc(r[0])}">${esc(r[2])}<br><span class="tiny">${esc(r[0])}</span></button>`).join('')
      : '<button type="button" disabled>該当なし</button>';
  }
  function saveForm() {
    readForm();
    const f = S.form;
    let a = f.asset;
    if (!a) {
      if (f.type === 'fund') return toast('銘柄を検索して選択してください');
      let t = (f.ticker || '').trim().toUpperCase();
      if (f.type === 'crypto') {
        t = t.replace(/[-\/]?(USD|JPY)$/, '');
        if (!/^[A-Z0-9]{2,10}$/.test(t)) return toast('ティッカーを正しく入力してください（例: BTC）');
        const coin = COINS.find((c) => c[0] === t);
        a = S.data.assets[t + '-USD'] || { symbol: t + '-USD', type: 'crypto', name: (coin ? coin[1] : t) + '（' + t + '）' };
      } else {
        if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) return toast('ティッカーを正しく入力してください');
        a = S.data.assets[t] || { symbol: t, type: 'us', name: t };
      }
    }
    const n = {}; let bad = null;
    const need = (k, label, opt) => { const v = parseNum(f[k]); if (Number.isNaN(v) || (v == null && !opt) || (v != null && v < 0)) bad = bad || label + 'を正しく入力してください'; n[k] = v; };
    let e;
    if (f.kind === 'sell') {
      if (!S.data.assets[a.symbol]) return toast('この銘柄の購入・積立を先に登録してください');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date) || f.date > L.localToday()) return toast('売却日を正しく入力してください（未来日は不可）');
      need('qty', '売却数量'); need('amount', '受取金額', true);
      if (a.type !== 'crypto') need('price', '単価', true);
      if (a.type === 'us') need('fx', '為替', true);
      if (!bad && (n.qty === 0 || n.amount === 0 || n.price === 0 || n.fx === 0)) bad = '0は入力できません';
      e = { kind: 'sell', symbol: a.symbol, account: f.account, date: f.date, qty: n.qty, amount: n.amount, price: n.price == null ? null : n.price, fx: n.fx == null ? null : n.fx };
      if (!bad) { // 売却日時点の保有数量を超えていないか
        const probe = Object.assign({ id: '__probe' }, e);
        const x = L.expandAll(ctx(), S.data.assets, S.data.entries.filter((y) => y.id !== f.id).concat([probe])).find((y) => y.entryId === '__probe');
        if (x && x.over) bad = '売却数量が、売却日時点のこの口座の保有数量を超えています';
      }
    } else if (f.kind === 'lot') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date) || f.date > L.localToday()) return toast('購入日を正しく入力してください（未来日は不可）');
      if (a.type === 'crypto') {
        need('qty', '数量'); need('amount', '購入金額', true);
        if (!bad && (n.qty === 0 || n.amount === 0)) bad = '0は入力できません';
        e = { kind: 'lot', symbol: a.symbol, account: f.account, date: f.date, qty: n.qty, amount: n.amount, price: null, fx: null };
      } else {
        const byAmount = a.type === 'fund' && f.unit === 'amount';
        if (byAmount) need('amount', '購入金額'); else need('qty', '数量');
        need('price', '単価', true);
        if (a.type === 'us') need('fx', '為替', true);
        if (!bad && ((byAmount ? n.amount : n.qty) === 0 || n.price === 0 || n.fx === 0)) bad = '0は入力できません';
        e = { kind: 'lot', symbol: a.symbol, account: f.account, date: f.date, qty: byAmount ? null : n.qty, amount: byAmount ? n.amount : null, price: n.price, fx: a.type === 'us' ? n.fx : null };
      }
    } else {
      const d = planDefaults(f.account);
      need('pAmount', '毎月の入金額'); need('day', '引落日'); need('lag', '営業日数', true); need('fee', '手数料', true); need('unitsNow', '保有数量', true);
      if (!bad && (!Number.isInteger(n.day) || n.day < 1 || n.day > 31)) bad = '引落日は1〜31で入力してください';
      if (!bad && !/^\d{4}-\d{2}$/.test(f.start)) bad = '開始年月を入力してください';
      if (!bad && f.end && f.end < f.start) bad = '終了年月が開始年月より前です';
      if (!bad && n.pAmount === 0) bad = '入金額に0は入力できません';
      const fee = n.fee == null ? d.fee : n.fee;
      if (!bad && fee >= n.pAmount) bad = '手数料が入金額以上です';
      e = { kind: 'plan', symbol: a.symbol, account: f.account, amount: n.pAmount, day: n.day, start: f.start, end: f.end || null,
        lag: n.lag == null ? d.lag : Math.round(n.lag), fee, unitsNow: n.unitsNow };
    }
    if (bad) return toast(bad);
    S.data.assets[a.symbol] = a;
    if (f.id) { e.id = f.id; S.data.entries = S.data.entries.map((x) => (x.id === f.id ? e : x)); }
    else { e.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7); S.data.entries.push(e); }
    saveData();
    S.form = null;
    toast(f.id ? '変更を保存しました' : '登録しました');
    location.hash = '#/h/' + encodeURIComponent(a.symbol);
  }

  // ---------- 画面: 設定 ----------
  function viewSettings() {
    const s = S.settings, st = S.status;
    const rows = st ? Object.keys(st.symbols).map((k) => { const x = st.symbols[k]; return `<tr><td><b>${esc(k)}</b><br><span class="tiny">${esc(x.name || '')}</span></td><td class="num" style="text-align:right">${x.ok ? esc(x.last) : '<span class="down">失敗</span>'}<br><span class="tiny">${x.ok ? num(x.close, 2) : esc(x.error || '')}</span></td></tr>`; }).join('') : '';
    return `
      <h1>設定</h1>
      <div class="card"><h2>GitHub接続（時価の取得元）</h2>
        <label class="f"><span>ユーザー名（owner）</span><input data-s="owner" type="text" value="${esc(s.owner)}" autocapitalize="off" autocomplete="off"></label>
        <label class="f"><span>データリポジトリ名</span><input data-s="repo" type="text" value="${esc(s.repo)}" autocapitalize="off" autocomplete="off"></label>
        <label class="f"><span>アクセストークン</span><input data-s="token" type="password" value="${esc(s.token)}" autocomplete="off"><span class="hint">Fine-grained token（対象=データリポジトリのみ・Contents と Actions: Read and write）。この端末内にのみ保存します。<br><a class="link" style="font-size:12px" target="_blank" rel="noopener" href="https://github.com/settings/personal-access-tokens/new?name=asset-app-iphone&description=asset-app+price+data&expires_in=365&contents=write&actions=write">GitHubでトークンを作成（入力済みの画面を開く）›</a><br>開いた画面で Repository access を「Only select repositories」→ データリポジトリ1つだけ選び、Contents と Actions が Read and write であることを確認して Generate token。<br>作成済みのトークンは <a class="link" style="font-size:12px" target="_blank" rel="noopener" href="https://github.com/settings/personal-access-tokens">トークン一覧</a> → 該当トークン → Permissions の編集で Actions を Read and write に変更すれば、そのまま使えます（「更新」ボタンでの時価取得に必要）。</span></label>
        <label class="f"><span>バックアップ用パスフレーズ（任意・推奨）</span><input data-s="pass" type="password" value="${esc(s.pass)}" autocomplete="off"><span class="hint">設定すると、入力データを暗号化（AES-256-GCM）してデータリポジトリへ自動バックアップします。忘れると復元できません。</span></label>
        <button class="btn" data-act="save-settings">保存して接続テスト</button>
      </div>
      <div class="card"><h2>データ</h2>
        <button class="btn sec" data-act="backup">今すぐクラウドへバックアップ</button>
        <button class="btn sec" data-act="restore">クラウドから復元</button>
        <button class="btn sec" data-act="export">ファイルに書き出す（JSON）</button>
        <button class="btn sec" data-act="import">ファイルから読み込む</button>
        <input type="file" id="import-file" accept="application/json,.json" hidden>
        <p class="tiny" style="margin-bottom:0">入力データはこの端末内（とパスフレーズ設定時の暗号化バックアップ）にのみ保存されます。ファンド出資のファンド名・金額も同じ扱いで、銘柄一覧（時価の取得用）には載せません。入力 ${S.data.entries.length} 件・ファンド出資 ${S.data.pfTx.length} 件。</p>
      </div>
      <div class="card"><h2>価格の取得状況</h2>
        ${st ? `<p class="tiny" style="margin-top:0">最終取得 ${esc(new Date(st.updated).toLocaleString('ja-JP'))}${st.index_error ? '・投信一覧の更新失敗: ' + esc(st.index_error) : ''}</p><table class="st">${rows}</table>` : '<p class="muted small" style="margin:0">未取得です。</p>'}
      </div>
      <p class="tiny" style="text-align:center">v${VERSION}・価格: 投資信託協会／Nasdaq／Coinbase／ECB参照レート（Frankfurter）・終値ベース</p>`;
  }
  async function saveSettings() {
    document.querySelectorAll('[data-s]').forEach((el) => { S.settings[el.dataset.s] = el.value.trim(); });
    localStorage.setItem(K_SET, JSON.stringify(S.settings));
    Sync.setConfig(S.settings);
    if (!Sync.configured()) return toast('ユーザー名・リポジトリ名・トークンを入力してください');
    try {
      const st = await Sync.getJson('status.json');
      toast(st ? '接続できました' : '接続できましたが、価格データがまだありません', 3500);
      await refresh(false);
    } catch (e) { S.lastError = e.message; toast(e.message, 6000); render(); }
  }
  function exportFile() {
    const blob = new Blob([JSON.stringify(S.data, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'asset-app_' + L.localToday().replace(/-/g, '') + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function importFile(file) {
    const r = new FileReader();
    r.onload = () => {
      try {
        const d = JSON.parse(r.result);
        if (!d || !Array.isArray(d.entries) || !d.assets) throw new Error('形式が違います');
        if (dataCount() && !confirm(`現在の入力（銘柄 ${S.data.entries.length} 件・ファンド出資 ${S.data.pfTx.length} 件）を、ファイルの内容（銘柄 ${d.entries.length} 件・ファンド出資 ${(d.pfTx || []).length} 件）で置き換えます。よろしいですか？`)) return;
        S.data = norm(d); saveData(); toast('読み込みました'); refresh(false); render();
      } catch (e) { toast('読み込めません: ' + e.message, 5000); }
    };
    r.readAsText(file);
  }

  // ---------- ルーティング・イベント ----------
  function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    return { name: parts[0] || 'home', arg: parts[1], arg2: parts[2], arg3: parts[3] };
  }
  let formKey = null;
  function render() {
    const r = route(), app = $('#app');
    let html, tab = 'home';
    if (r.name === 'h') html = viewHolding(r.arg);
    else if (r.name === 'pf') html = viewPf(r.arg);
    else if (['pfnew', 'pfedit', 'pftx', 'pftxedit'].includes(r.name)) {
      tab = 'add';
      const key = [r.name, r.arg || '', r.arg2 || '', r.arg3 || ''].join('/');
      if (!S.form || formKey !== key) {
        S.form = newPfForm(r); formKey = key;
        if (!S.form) { formKey = null; location.hash = '#/'; return; }
      }
      html = viewPfForm();
    } else if (r.name === 'add' || r.name === 'edit' || r.name === 'sell') {
      tab = 'add';
      const key = r.name + '/' + (r.arg || '');
      if (!S.form || formKey !== key) {
        const entry = r.name === 'edit' ? S.data.entries.find((e) => e.id === r.arg) : null;
        if (r.name === 'edit' && !entry) { location.hash = '#/'; return; }
        S.form = newForm(r.name === 'edit' ? null : r.arg, entry, r.name === 'sell'); formKey = key;
      }
      html = viewForm();
    } else if (r.name === 'settings') { html = viewSettings(); tab = 'settings'; }
    else html = viewHome();
    if (tab !== 'add') { S.form = null; formKey = null; }
    app.innerHTML = html;
    document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
    drawHome(); drawHolding(); drawPf();
  }
  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button, a'); if (!t) return;
    const d = t.dataset;
    try {
      if (d.range) { S.range = d.range; render(); }
      else if (d.cur) { S.cur = d.cur; savePrefs(); render(); }
      else if (d.act === 'toggle-ideco') { S.hideIdeco = !S.hideIdeco; savePrefs(); render(); }
      else if (d.act === 'toggle-funds') { S.hideFunds = !S.hideFunds; savePrefs(); render(); }
      else if (d.coin) { readForm(); S.form.ticker = d.coin; render(); }
      else if (d.alloc) { S.allocBy = d.alloc; render(); }
      else if (d.seg) {
        readForm(); S.form[d.seg] = d.val;
        if (d.seg === 'type') {
          S.form.asset = null; S.form.ticker = '';
          if (d.val !== 'fund') S.form.kind = 'lot';
          if (d.val === 'crypto') S.form.account = 'crypto'; else if (S.form.account === 'crypto') S.form.account = 'nisa_t';
        }
        render();
      } else if (d.fund) {
        readForm();
        const r = S.index.funds.find((x) => x[0] === d.fund);
        S.form.asset = S.data.assets[r[0]] || { symbol: r[0], type: 'fund', isin: r[1], name: r[2] };
        render();
      } else if (d.del) {
        const e = S.data.entries.find((x) => x.id === d.del);
        if (e && confirm('この入力を削除しますか？')) {
          S.data.entries = S.data.entries.filter((x) => x.id !== d.del);
          saveData(); toast('削除しました');
          if (!S.data.entries.some((x) => x.symbol === e.symbol)) location.hash = '#/'; else render();
        }
      } else if (d.pfdel) {
        const t = S.data.pfTx.find((x) => x.id === d.pfdel);
        if (t && confirm(`この${kindLabel(t)}の入力（${t.date}）を削除しますか？`)) { S.data.pfTx = S.data.pfTx.filter((x) => x.id !== t.id); saveData(); toast('削除しました'); render(); }
      } else if (d.pffunddel) {
        const p = S.data.pfunds[d.pffunddel];
        if (p && confirm(`「${p.name}」と、その入力 ${pfTxOf(p.id).length} 件をすべて削除しますか？`)) {
          delete S.data.pfunds[p.id]; S.data.pfTx = S.data.pfTx.filter((x) => x.fund !== p.id);
          saveData(); toast('削除しました'); location.hash = '#/';
        }
      } else if (d.act === 'pf-save') savePfForm();
      else if (d.act === 'refresh') await fetchNow();
      else if (d.act === 'sell-all') { readForm(); S.form.qty = String(+(+d.val).toFixed(8)); render(); }
      else if (d.act === 'unpick') { readForm(); S.form.asset = null; render(); }
      else if (d.act === 'save') saveForm();
      else if (d.act === 'save-settings') await saveSettings();
      else if (d.act === 'backup') { if (!Sync.configured()) toast('先にGitHub接続を保存してください'); else await backupNow(false); }
      else if (d.act === 'restore') {
        if (!Sync.configured() || !S.settings.pass) toast('GitHub接続とパスフレーズを先に保存してください');
        else if (!dataCount() || confirm('この端末のデータをクラウドのバックアップで置き換えます。よろしいですか？')) { if (await restoreCloud(false)) { toast('復元しました'); refresh(false); render(); } }
      } else if (d.act === 'export') exportFile();
      else if (d.act === 'import') $('#import-file').click();
    } catch (e) { toast(e.message, 6000); }
  });
  document.addEventListener('input', (ev) => { if (ev.target.id === 'fund-q') searchFunds(ev.target.value); });
  document.addEventListener('change', (ev) => {
    if (ev.target.id === 'import-file' && ev.target.files[0]) { importFile(ev.target.files[0]); ev.target.value = ''; }
    else if (ev.target.dataset.rerender) { readForm(); render(); }
  });
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { drawHome(); drawHolding(); drawPf(); }, 150); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.status && Date.now() - (S.lastRefresh || 0) > 15 * 60000) { S.lastRefresh = Date.now(); refresh(false); } });

  // ---------- 起動 ----------
  (async function init() {
    loadLocal();
    render();
    // 端末内キャッシュの読込が詰まっても画面を止めない
    await Promise.race([loadCache(), new Promise((ok) => setTimeout(ok, 2000))]);
    render();
    S.lastRefresh = Date.now();
    refresh(false);
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      // 新しい版に切り替わったら1回だけ読み込み直す（開き直さなくても反映）
      const had = !!navigator.serviceWorker.controller; let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded) { reloaded = true; location.reload(); } });
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
    }
  })();
})();
