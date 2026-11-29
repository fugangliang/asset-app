/* 計算ロジック（純関数・DOM非依存）。ブラウザでは window.Logic、Node では module.exports。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Logic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PER = { fund: 10000, us: 1, crypto: 1 }; // 投信の単価は1万口あたり
  const isUsd = (a) => a.type === 'us' || a.type === 'crypto'; // 米ドル建て資産
  const DAY = 86400000;

  const toMs = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
  const addDays = (s, n) => fromMs(toMs(s) + n * DAY);
  const pad = (n) => String(n).padStart(2, '0');
  function localToday(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  // rows = [[date, close], ...] 昇順
  function idxOnOrBefore(rows, date) {
    let lo = 0, hi = rows.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid][0] <= date) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }
  function idxOnOrAfter(rows, date) {
    const i = idxOnOrBefore(rows, date);
    if (i >= 0 && rows[i][0] === date) return i;
    return i + 1 < rows.length ? i + 1 : -1;
  }
  function closeOn(rows, date) {
    if (!rows) return null;
    const i = idxOnOrBefore(rows, date);
    return i < 0 ? null : rows[i][1];
  }

  // ctx = { prices: {symbol: {rows}}, fx: rows(USDJPY), today }
  const rowsOf = (ctx, symbol) => (ctx.prices[symbol] && ctx.prices[symbol].rows) || null;

  /** 1単位（投信=1口・米国株=1株）あたりの円評価額 */
  function unitJpy(ctx, asset, date) {
    const p = closeOn(rowsOf(ctx, asset.symbol), date);
    if (p == null) return null;
    if (isUsd(asset)) {
      const f = closeOn(ctx.fx, date);
      return f == null ? null : (p / PER[asset.type]) * f;
    }
    return p / PER.fund;
  }
  /** 表示通貨（ctx.cur = 'JPY' | 'USD'）での1単位の評価額 */
  function unitIn(ctx, asset, date) {
    if (ctx.cur !== 'USD') return unitJpy(ctx, asset, date);
    const p = closeOn(rowsOf(ctx, asset.symbol), date);
    if (p == null) return null;
    if (isUsd(asset)) return p / PER[asset.type];
    const f = closeOn(ctx.fx, date);
    return f == null ? null : p / PER.fund / f;
  }
  const costIn = (ctx, e) => (ctx.cur === 'USD' ? e.costUsd : e.cost);

  /** スポット購入 → イベント1件（解決不能なら unresolved） */
  function expandLot(ctx, asset, lot) {
    const base = { entryId: lot.id, src: 'lot', symbol: lot.symbol, account: lot.account, date: lot.date, execDate: lot.date };
    let est = false;
    const fxd = closeOn(ctx.fx, lot.date);
    // 数量と円建ての購入金額が両方ある場合（暗号資産など）：価格履歴がなくても確定
    if (lot.qty != null && lot.amount != null) {
      const f0 = lot.fx != null ? lot.fx : fxd;
      const usd = f0 == null ? null : lot.amount / f0;
      return [Object.assign(base, { units: lot.qty, cost: lot.amount, costNative: isUsd(asset) ? usd : lot.amount, costUsd: usd, est: false })];
    }
    let price = lot.price;
    if (price == null) { price = closeOn(rowsOf(ctx, lot.symbol), lot.date); est = true; }
    if (price == null) return [Object.assign(base, { unresolved: true, reason: '購入日の価格がない' })];
    let unit = price / PER[asset.type]; // 現地通貨建て1単位
    let fx = 1;
    if (isUsd(asset)) {
      fx = lot.fx;
      if (fx == null) { fx = fxd; est = true; }
      if (fx == null) return [Object.assign(base, { unresolved: true, reason: '購入日の為替がない' })];
    }
    let units, cost;
    if (lot.qty != null) { units = lot.qty; cost = units * unit * fx; }
    else { cost = lot.amount; units = cost / (unit * fx); }
    const costUsd = isUsd(asset) ? cost / fx : (fxd == null ? null : cost / fxd);
    return [Object.assign(base, { units, cost, costNative: cost / fx, costUsd, est })];
  }

  /** 毎月積立 → 月次イベント列。約定日は「引落日以降の最初の営業日＋lag営業日」の価格 */
  function expandPlan(ctx, asset, plan) {
    const rows = rowsOf(ctx, plan.symbol);
    const out = [];
    const curYm = ctx.today.slice(0, 7);
    const endYm = plan.end && plan.end < curYm ? plan.end : curYm;
    let y = +plan.start.slice(0, 4), m = +plan.start.slice(5, 7);
    for (let guard = 0; guard < 1200; guard++) {
      const ym = y + '-' + pad(m);
      if (ym > endYm) break;
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const cd = ym + '-' + pad(Math.min(plan.day || 1, lastDay));
      if (cd > ctx.today) break;
      const ev = { entryId: plan.id, src: 'plan', symbol: plan.symbol, account: plan.account, date: cd };
      let i = rows ? idxOnOrAfter(rows, cd) : -1;
      if (i >= 0) i += plan.lag || 0;
      if (!rows || i < 0 || i >= rows.length) {
        out.push(Object.assign(ev, { pending: true, cost: plan.amount }));
      } else {
        const execDate = rows[i][0];
        const fxe = closeOn(ctx.fx, execDate);
        const fx = isUsd(asset) ? fxe : 1;
        if (fx == null) out.push(Object.assign(ev, { pending: true, cost: plan.amount }));
        else {
          const unit = (rows[i][1] / PER[asset.type]) * fx;
          const net = plan.amount - (plan.fee || 0);
          out.push(Object.assign(ev, { execDate, units: net / unit, cost: plan.amount, costNative: plan.amount / fx, costUsd: fxe == null ? null : plan.amount / fxe, est: true }));
        }
      }
      if (++m > 12) { m = 1; y++; }
    }
    // 証券口座の実際の保有口数で補正（推定口数を比例配分）
    if (plan.unitsNow != null) {
      const sum = out.reduce((s, e) => s + (e.pending ? 0 : e.units), 0);
      if (sum > 0) { const k = plan.unitsNow / sum; out.forEach((e) => { if (!e.pending) { e.units *= k; e.est = false; } }); }
    }
    return out;
  }

  /** 売却 → イベント1件（受取額のみ確定。取得原価の減額は applySells で付与） */
  function expandSell(ctx, asset, s) {
    const base = { entryId: s.id, src: 'sell', sell: true, symbol: s.symbol, account: s.account, date: s.date, execDate: s.date, qty: s.qty };
    const fxd = closeOn(ctx.fx, s.date);
    if (s.amount != null) { // 円建ての受取金額を直接入力
      const f0 = s.fx != null ? s.fx : fxd;
      return [Object.assign(base, { proceeds: s.amount, proceedsUsd: f0 == null ? null : s.amount / f0, est: false })];
    }
    let est = false, price = s.price;
    if (price == null) { price = closeOn(rowsOf(ctx, s.symbol), s.date); est = true; }
    if (price == null) return [Object.assign(base, { unresolved: true, reason: '売却日の価格がない' })];
    const unit = price / PER[asset.type];
    let fx = 1;
    if (isUsd(asset)) {
      fx = s.fx;
      if (fx == null) { fx = fxd; est = true; }
      if (fx == null) return [Object.assign(base, { unresolved: true, reason: '売却日の為替がない' })];
    }
    const proceeds = s.qty * unit * fx;
    return [Object.assign(base, { proceeds, proceedsUsd: isUsd(asset) ? s.qty * unit : (fxd == null ? null : proceeds / fxd), est })];
  }

  /**
   * 売却イベントに、取得原価の減額（銘柄×口座ごとの平均取得単価）と実現損益を付与する。
   * 売却イベントは units・cost が負になり、集計・推移はそのまま加算すればよい。
   */
  function applySells(ev) {
    if (!ev.some((e) => e.sell)) return ev;
    const order = live(ev).map((e, i) => [e, i]).sort((x, y) =>
      (x[0].execDate < y[0].execDate ? -1 : x[0].execDate > y[0].execDate ? 1 : (x[0].sell ? 1 : 0) - (y[0].sell ? 1 : 0) || x[1] - y[1]));
    const pools = {};
    for (const [e] of order) {
      const k = e.symbol + '|' + e.account;
      const p = pools[k] = pools[k] || { units: 0, cost: 0, costUsd: 0, costNative: 0, usdBad: false };
      if (!e.sell) {
        p.units += e.units; p.cost += e.cost; p.costNative += e.costNative || 0;
        if (e.costUsd == null) p.usdBad = true; else p.costUsd += e.costUsd;
        continue;
      }
      if (e.qty > p.units * (1 + 1e-6)) { e.unresolved = true; e.reason = '売却数量が保有数量を超えている'; e.over = true; continue; }
      const r = e.qty >= p.units * (1 - 1e-6) ? 1 : e.qty / p.units;
      e.units = -e.qty;
      e.cost = -p.cost * r; e.costNative = -p.costNative * r;
      e.costUsd = p.usdBad ? null : -p.costUsd * r;
      e.realized = e.proceeds + e.cost;
      e.realizedUsd = e.proceedsUsd == null || e.costUsd == null ? null : e.proceedsUsd + e.costUsd;
      p.units += e.units; p.cost += e.cost; p.costNative += e.costNative; p.costUsd += e.costUsd || 0;
      if (r === 1) { p.units = 0; p.cost = 0; p.costNative = 0; p.costUsd = 0; p.usdBad = false; }
    }
    return ev;
  }

  /** 全エントリ → イベント列 */
  function expandAll(ctx, assets, entries) {
    let ev = [];
    for (const e of entries) {
      const a = assets[e.symbol];
      if (!a) continue;
      ev = ev.concat(e.kind === 'plan' ? expandPlan(ctx, a, e) : e.kind === 'sell' ? expandSell(ctx, a, e) : expandLot(ctx, a, e));
    }
    return applySells(ev);
  }
  const live = (ev) => ev.filter((e) => !e.pending && !e.unresolved);

  /** XIRR（年率・二分法）。flows=[{date, amount}] 出金は負。解なしは null */
  function xirr(flows) {
    if (flows.length < 2) return null;
    const t0 = Math.min.apply(null, flows.map((f) => toMs(f.date)));
    const cf = flows.map((f) => [(toMs(f.date) - t0) / DAY / 365, f.amount]);
    const npv = (r) => cf.reduce((s, c) => s + c[1] / Math.pow(1 + r, c[0]), 0);
    let lo = -0.9999, hi = 1000;
    let flo = npv(lo), fhi = npv(hi);
    if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return null;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2, fm = npv(mid);
      if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
      if (hi - lo < 1e-9) break;
    }
    return (lo + hi) / 2;
  }

  /** イベント集合の集計（評価額・損益・IRR・前日比） */
  function summarize(ctx, assets, events, minIrrDays) {
    const ev = live(events);
    const bySym = {};
    let cost = 0, value = 0, prev = 0, missing = false, first = null, invested = 0, realized = 0, proceeds = 0, sells = 0;
    const flows = [];
    for (const e of ev) {
      (bySym[e.symbol] = bySym[e.symbol] || { units: 0 }).units += e.units;
      const c = costIn(ctx, e);
      if (c == null) missing = true; else cost += c;
      if (e.sell) { // 売却：受取額を入金として扱う
        const pr = ctx.cur === 'USD' ? e.proceedsUsd : e.proceeds;
        if (pr == null) missing = true;
        else { proceeds += pr; if (c != null) realized += pr + c; flows.push({ date: e.date, amount: pr }); }
        sells++;
      } else { invested += c || 0; flows.push({ date: e.date, amount: -(c || 0) }); }
      if (!first || e.date < first) first = e.date;
    }
    if (Math.abs(cost) < 1e-6) cost = 0;
    for (const sym in bySym) {
      if (Math.abs(bySym[sym].units) < 1e-9) { bySym[sym].units = 0; continue; } // 全量売却済み
      const a = assets[sym], rows = rowsOf(ctx, sym);
      const u = unitIn(ctx, a, ctx.today);
      if (u == null) { missing = true; continue; }
      value += bySym[sym].units * u;
      const i = idxOnOrBefore(rows, ctx.today);
      const pu = i > 0 ? unitIn(ctx, a, rows[i - 1][0]) : null;
      prev += bySym[sym].units * (pu == null ? u : pu);
    }
    flows.push({ date: ctx.today, amount: value });
    const days = first ? (toMs(ctx.today) - toMs(first)) / DAY : 0;
    const irr = !missing && invested > 0 && days >= (minIrrDays == null ? 30 : minIrrDays) ? xirr(flows) : null;
    const units = Object.keys(bySym).length === 1 ? bySym[Object.keys(bySym)[0]].units : null;
    return {
      units, cost, value, pnl: value - cost, pct: cost > 0 ? (value - cost) / cost : null, irr,
      dayChange: value - prev, dayPct: prev > 0 ? (value - prev) / prev : null,
      invested, realized, proceeds, sells, first, days, missing, costNative: ev.reduce((s, e) => s + (e.costNative || 0), 0),
      pendingCost: events.filter((e) => e.pending).reduce((s, e) => s + e.cost, 0), // 常に円
      unresolved: events.filter((e) => e.unresolved).length,
    };
  }

  /** 評価額・投資元本の日次推移（平日）。[{date, value, cost}] */
  function series(ctx, assets, events) {
    const ev = live(events).slice().sort((a, b) => (a.execDate < b.execDate ? -1 : 1));
    if (!ev.length) return [];
    const out = [];
    const units = {};
    let cost = 0, k = 0;
    const end = toMs(ctx.today);
    for (let t = toMs(ev[0].execDate); t <= end; t += DAY) {
      const dow = new Date(t).getUTCDay();
      const d = fromMs(t);
      while (k < ev.length && ev[k].execDate <= d) { units[ev[k].symbol] = (units[ev[k].symbol] || 0) + ev[k].units; cost += costIn(ctx, ev[k]) || 0; k++; }
      if ((dow === 0 || dow === 6) && t !== end) continue;
      let v = 0;
      for (const sym in units) { const u = unitIn(ctx, assets[sym], d); if (u != null) v += units[sym] * u; }
      out.push({ date: d, value: v, cost });
    }
    return out;
  }

  // ---------- 非上場ファンドへの出資（時価の自動取得なし・評価額は手入力のNAV） ----------
  // fund = { id, name, cur: 'JPY'|'USD', commitment(ファンド通貨・任意) }
  // tx   = { id, fund, kind: 'call'(払込) | 'dist'(分配) | 'nav'(評価額の報告), date, amount(ファンド通貨), fx(円/ドル・任意), part }
  // part='carry' はキャリー分（nav=未受取の見込み額・dist=受取）。出資分とは別に集計する（呼び出し側で分けて渡す）
  const pfCur = (fund) => (fund.cur === 'USD' ? 'USD' : 'JPY');
  /** ファンド通貨の金額を cur('JPY'|'USD') へ換算。為替がなければ null（黙って0にしない） */
  function pfConv(ctx, fund, amount, date, fxOverride, cur) {
    if (cur === pfCur(fund)) return amount;
    const f = fxOverride != null ? fxOverride : closeOn(ctx.fx, date);
    if (f == null) return null;
    return pfCur(fund) === 'USD' ? amount * f : amount / f;
  }
  // 日付順。同日はNAVを最後に置く（NAVは基準日当日の払込・分配を反映済みとみなす）
  const pfSort = (txs) => txs.map((t, i) => [t, i]).sort((x, y) =>
    (x[0].date < y[0].date ? -1 : x[0].date > y[0].date ? 1 : (x[0].kind === 'nav' ? 1 : 0) - (y[0].kind === 'nav' ? 1 : 0) || x[1] - y[1])).map((x) => x[0]);
  /**
   * date 時点の状態（ファンド通貨建て）。
   * 評価額 = 直近のNAV報告 ＋ その後の払込 − その後の分配（NAV報告がなければ 払込−分配）。0未満にはしない。
   */
  function pfState(txs, date) {
    let called = 0, distributed = 0, nav = null, navDate = null, after = 0, moved = false;
    for (const t of pfSort(txs)) {
      if (t.date > date) break;
      if (t.kind === 'nav') { nav = t.amount; navDate = t.date; after = 0; moved = false; continue; }
      if (t.kind === 'call') { called += t.amount; after += t.amount; } else { distributed += t.amount; after -= t.amount; }
      moved = true;
    }
    return { called, distributed, navDate, value: Math.max(0, (nav == null ? 0 : nav) + after), est: nav == null || moved };
  }
  /** 1ファンドの成績。cur 省略時は表示通貨（ctx.cur）。IRRは払込を出金、分配と現在の評価額を入金とみなす */
  function pfSummary(ctx, fund, txs, cur, minIrrDays) {
    cur = cur || (ctx.cur === 'USD' ? 'USD' : 'JPY');
    const st = pfState(txs, ctx.today);
    let called = 0, distributed = 0, missing = false, first = null;
    const flows = [];
    for (const t of txs) {
      if (t.kind === 'nav' || t.date > ctx.today) continue;
      const v = pfConv(ctx, fund, t.amount, t.date, t.fx, cur);
      if (v == null) { missing = true; continue; }
      if (t.kind === 'call') { called += v; flows.push({ date: t.date, amount: -v }); }
      else { distributed += v; flows.push({ date: t.date, amount: v }); }
      if (!first || t.date < first) first = t.date;
    }
    const nav = pfConv(ctx, fund, st.value, ctx.today, null, cur);
    if (nav == null) missing = true;
    const hasC = fund.commitment != null;
    const ok = !missing && called > 0;
    const days = first ? (toMs(ctx.today) - toMs(first)) / DAY : 0;
    return {
      cur, nav, navDate: st.navDate, navEst: st.est, called, distributed, missing, first, days, flows,
      gross: missing ? null : nav + distributed, // 評価額＋受取済み（払込がないキャリー分でも出る）
      commitment: hasC ? pfConv(ctx, fund, fund.commitment, ctx.today, null, cur) : null,
      unfunded: hasC ? pfConv(ctx, fund, Math.max(0, fund.commitment - st.called), ctx.today, null, cur) : null,
      calledPct: hasC && fund.commitment > 0 ? st.called / fund.commitment : null,
      pnl: ok ? nav + distributed - called : null, pct: ok ? (nav + distributed - called) / called : null,
      tvpi: ok ? (nav + distributed) / called : null, dpi: ok ? distributed / called : null, rvpi: ok ? nav / called : null,
      irr: ok && days >= (minIrrDays == null ? 30 : minIrrDays) ? xirr(flows.concat([{ date: ctx.today, amount: nav }])) : null,
      count: txs.length,
    };
  }
  /** 全ファンドの合算（表示通貨）。IRRは全ファンドの資金の出入りを合算した年率 */
  function pfTotal(ctx, funds, txs, minIrrDays) {
    const t = { nav: 0, called: 0, distributed: 0, unfunded: 0, missing: false, n: funds.length, first: null };
    let flows = [];
    for (const f of funds) {
      const s = pfSummary(ctx, f, txs.filter((x) => x.fund === f.id));
      if (s.missing) t.missing = true;
      t.nav += s.nav || 0; t.called += s.called; t.distributed += s.distributed; t.unfunded += s.unfunded || 0;
      flows = flows.concat(s.flows);
      if (s.first && (!t.first || s.first < t.first)) t.first = s.first;
    }
    const ok = !t.missing && t.called > 0;
    const days = t.first ? (toMs(ctx.today) - toMs(t.first)) / DAY : 0;
    t.gross = t.missing ? null : t.nav + t.distributed;
    t.pnl = ok ? t.nav + t.distributed - t.called : null;
    t.pct = ok ? t.pnl / t.called : null;
    t.tvpi = ok ? (t.nav + t.distributed) / t.called : null;
    t.dpi = ok ? t.distributed / t.called : null;
    t.irr = ok && days >= (minIrrDays == null ? 30 : minIrrDays) ? xirr(flows.concat([{ date: ctx.today, amount: t.nav }])) : null;
    return t;
  }
  /** 簿価（PBR1.0倍）＝ファンド通貨での払込累計−分配累計（0未満にしない）を直近為替で換算。NAVは使わない。換算不能は null */
  function pfBook(ctx, fund, txs, cur) {
    cur = cur || (ctx.cur === 'USD' ? 'USD' : 'JPY');
    const st = pfState(txs.filter((t) => t.kind !== 'nav'), ctx.today);
    return pfConv(ctx, fund, st.value, ctx.today, null, cur);
  }
  /** 全ファンドの簿価合計。{value, missing, items:[{fund, value}]}（換算不能のファンドは合計から外し missing=true） */
  function pfBookTotal(ctx, funds, txs, cur) {
    const out = { value: 0, missing: false, items: [] };
    for (const f of funds) {
      const v = pfBook(ctx, f, txs.filter((x) => x.fund === f.id), cur);
      if (v == null) { out.missing = true; continue; }
      out.value += v;
      if (v > 0) out.items.push({ fund: f, value: v });
    }
    return out;
  }
  /** 1ファンドの推移（初回入力日・各月末・今日）。[{date, nav, called, distributed}]。換算不能は null */
  function pfSeries(ctx, fund, txs, cur) {
    cur = cur || (ctx.cur === 'USD' ? 'USD' : 'JPY');
    const sorted = pfSort(txs.filter((t) => t.date <= ctx.today));
    if (!sorted.length) return [];
    const dates = [sorted[0].date];
    let y = +sorted[0].date.slice(0, 4), m = +sorted[0].date.slice(5, 7);
    for (let guard = 0; guard < 1200; guard++) {
      const d = y + '-' + pad(m) + '-' + pad(new Date(Date.UTC(y, m, 0)).getUTCDate());
      if (d >= ctx.today) break;
      if (d > dates[dates.length - 1]) dates.push(d);
      if (++m > 12) { m = 1; y++; }
    }
    if (ctx.today > dates[dates.length - 1]) dates.push(ctx.today);
    return dates.map((d) => {
      let called = 0, distributed = 0;
      for (const t of sorted) {
        if (t.date > d) break;
        if (t.kind === 'nav') continue;
        const v = pfConv(ctx, fund, t.amount, t.date, t.fx, cur);
        if (v == null) { called = distributed = null; break; }
        if (t.kind === 'call') called += v; else distributed += v;
      }
      return { date: d, nav: pfConv(ctx, fund, pfState(sorted, d).value, d, null, cur), called, distributed };
    });
  }

  return { PER, isUsd, unitIn, toMs, fromMs, addDays, localToday, idxOnOrBefore, idxOnOrAfter, closeOn, unitJpy,
    expandLot, expandPlan, expandSell, applySells, expandAll, live, xirr, summarize, series,
    pfCur, pfConv, pfState, pfSummary, pfTotal, pfSeries, pfBook, pfBookTotal };
});
