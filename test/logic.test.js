const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../docs/logic.js');

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);
// 平日のみの価格系列を生成
function mkRows(from, to, fn) {
  const rows = []; let i = 0;
  for (let t = L.toMs(from); t <= L.toMs(to); t += 86400000) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) rows.push([L.fromMs(t), fn(i++)]);
  }
  return rows;
}
const assets = { F: { symbol: 'F', type: 'fund' }, U: { symbol: 'U', type: 'us' } };

test('xirr: 1年で+10%は年率10%', () => {
  near(L.xirr([{ date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: 110 }]), 0.10, 1e-6);
});
test('xirr: Excel XIRR の公式例（0.373362535）', () => {
  const r = L.xirr([
    { date: '2008-01-01', amount: -10000 }, { date: '2008-03-01', amount: 2750 },
    { date: '2008-10-30', amount: 4250 }, { date: '2009-02-15', amount: 3250 }, { date: '2009-04-01', amount: 2750 }]);
  near(r, 0.373362535, 1e-6);
});
test('xirr: 符号が変わらなければ null', () => {
  assert.equal(L.xirr([{ date: '2025-01-01', amount: -1 }, { date: '2025-06-01', amount: -1 }]), null);
});
test('closeOn: 休日は直前営業日の値', () => {
  const rows = [['2026-01-05', 1], ['2026-01-06', 2], ['2026-01-09', 3]];
  assert.equal(L.closeOn(rows, '2026-01-08'), 2);
  assert.equal(L.closeOn(rows, '2026-01-04'), null);
  assert.equal(L.idxOnOrAfter(rows, '2026-01-07'), 2);
  assert.equal(L.idxOnOrAfter(rows, '2026-01-10'), -1);
});
test('投信スポット: 口数×基準価額/1万、時価・損益', () => {
  const ctx = { prices: { F: { rows: [['2025-01-06', 10000], ['2026-01-06', 12000]] } }, fx: [], today: '2026-01-06' };
  const ev = L.expandLot(ctx, assets.F, { id: 'a', kind: 'lot', symbol: 'F', account: 'x', date: '2025-01-06', qty: 500000, price: 10000 });
  near(ev[0].cost, 500000);
  const s = L.summarize(ctx, assets, ev);
  near(s.value, 600000); near(s.pnl, 100000); near(s.pct, 0.2); near(s.irr, 0.2, 1e-3);
});
test('投信スポット: 金額入力・単価空欄は当日基準価額で口数を推定', () => {
  const ctx = { prices: { F: { rows: [['2025-01-06', 20000]] } }, fx: [], today: '2025-01-06' };
  const ev = L.expandLot(ctx, assets.F, { id: 'a', symbol: 'F', account: 'x', date: '2025-01-06', amount: 100000 });
  near(ev[0].units, 50000); assert.equal(ev[0].est, true);
});
test('米国株: 取得額は購入時為替、評価額は現在為替', () => {
  const ctx = { prices: { U: { rows: [['2025-01-06', 100], ['2026-01-06', 120]] } }, fx: [['2025-01-06', 150], ['2026-01-06', 160]], today: '2026-01-06' };
  const ev = L.expandLot(ctx, assets.U, { id: 'a', symbol: 'U', account: 'x', date: '2025-01-06', qty: 10, price: 100, fx: 150 });
  near(ev[0].cost, 150000); near(ev[0].costNative, 1000);
  const s = L.summarize(ctx, assets, ev);
  near(s.value, 10 * 120 * 160); near(s.pnl, 42000);
});
test('価格未取得のスポットは unresolved（黙って0円にしない）', () => {
  const ctx = { prices: {}, fx: [], today: '2026-01-06' };
  const ev = L.expandLot(ctx, assets.F, { id: 'a', symbol: 'F', account: 'x', date: '2025-01-06', qty: 1 });
  assert.equal(ev[0].unresolved, true);
  assert.equal(L.summarize(ctx, assets, ev).unresolved, 1);
});
test('積立: 月次展開・休日繰延・約定ラグ・手数料', () => {
  const rows = mkRows('2026-01-01', '2026-03-31', () => 10000);
  const ctx = { prices: { F: { rows } }, fx: [], today: '2026-03-31' };
  // 2026-02-01 は日曜 → 2/2(月) が引落後最初の営業日、lag=1 で 2/3 約定
  const ev = L.expandPlan(ctx, assets.F, { id: 'p', symbol: 'F', account: 'x', amount: 50000, day: 1, start: '2026-01', lag: 1, fee: 0 });
  assert.equal(ev.length, 3);
  assert.equal(ev[1].date, '2026-02-01'); assert.equal(ev[1].execDate, '2026-02-03');
  near(ev[1].units, 50000);
  const ev2 = L.expandPlan(ctx, assets.F, { id: 'p', symbol: 'F', account: 'x', amount: 50000, day: 1, start: '2026-01', lag: 0, fee: 171 });
  near(ev2[0].units, 49829); near(ev2[0].cost, 50000);
});
test('積立: 月末日の丸め・終了年月・約定待ち', () => {
  const rows = mkRows('2026-01-01', '2026-03-20', () => 10000);
  const ctx = { prices: { F: { rows } }, fx: [], today: '2026-03-31' };
  const ev = L.expandPlan(ctx, assets.F, { id: 'p', symbol: 'F', account: 'x', amount: 10000, day: 31, start: '2026-01', lag: 0 });
  assert.deepEqual(ev.map((e) => e.date), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.equal(ev[2].pending, true); // 価格がまだ無い
  const s = L.summarize(ctx, assets, ev);
  near(s.cost, 20000); near(s.pendingCost, 10000);
  const ev2 = L.expandPlan(ctx, assets.F, { id: 'p', symbol: 'F', account: 'x', amount: 10000, day: 5, start: '2026-01', end: '2026-02', lag: 0 });
  assert.equal(ev2.length, 2);
});
test('積立: 実際の保有口数で補正', () => {
  const rows = mkRows('2026-01-01', '2026-03-31', () => 10000);
  const ctx = { prices: { F: { rows } }, fx: [], today: '2026-03-31' };
  const ev = L.expandPlan(ctx, assets.F, { id: 'p', symbol: 'F', account: 'x', amount: 10000, day: 5, start: '2026-01', lag: 0, unitsNow: 33000 });
  near(ev.reduce((s, e) => s + e.units, 0), 33000);
  near(L.summarize(ctx, assets, ev).value, 33000);
});
test('積立のIRR: 毎月定額・価格が年率約12.7%で上昇 → IRRも同水準', () => {
  const rows = mkRows('2023-01-02', '2026-01-02', (i) => 10000 * Math.pow(1.01, i / 21.75));
  const ctx = { prices: { F: { rows } }, fx: [], today: '2026-01-02' };
  const ev = L.expandPlan(ctx, assets.F, { id: 'p', symbol: 'F', account: 'x', amount: 30000, day: 10, start: '2023-01', lag: 0 });
  const s = L.summarize(ctx, assets, ev);
  const annual = Math.pow(rows[rows.length - 1][1] / rows[0][1], 1 / 3) - 1;
  near(s.irr, annual, 0.01);
});
test('series: 元本は約定日に積み上がり、最終点は summarize と一致', () => {
  const rows = mkRows('2026-01-01', '2026-03-31', (i) => 10000 + i * 10);
  const ctx = { prices: { F: { rows } }, fx: [], today: '2026-03-31' };
  const ev = L.expandPlan(ctx, assets.F, { id: 'p', symbol: 'F', account: 'x', amount: 10000, day: 5, start: '2026-01', lag: 0 });
  const se = L.series(ctx, assets, ev);
  const s = L.summarize(ctx, assets, ev);
  assert.equal(se[0].date, '2026-01-05'); near(se[0].cost, 10000);
  near(se[se.length - 1].value, s.value, 1e-6); near(se[se.length - 1].cost, 30000);
});
test('前日比: 直近2営業日の差', () => {
  const ctx = { prices: { F: { rows: [['2026-01-05', 10000], ['2026-01-06', 10100]] } }, fx: [], today: '2026-01-07' };
  const ev = L.expandLot(ctx, assets.F, { id: 'a', symbol: 'F', account: 'x', date: '2026-01-05', qty: 10000, price: 10000 });
  const s = L.summarize(ctx, assets, ev);
  near(s.dayChange, 100); near(s.dayPct, 0.01);
});

// ---- v1.1.0: ドル建て表示・暗号資産 ----
const assets2 = { F: { symbol: 'F', type: 'fund' }, U: { symbol: 'U', type: 'us' }, C: { symbol: 'C', type: 'crypto' } };
test('ドル建て: 米国株は為替の影響を受けず株価の損益だけになる', () => {
  const ctx = { cur: 'USD', prices: { U: { rows: [['2025-01-06', 100], ['2026-01-06', 120]] } }, fx: [['2025-01-06', 150], ['2026-01-06', 160]], today: '2026-01-06' };
  const ev = L.expandLot(ctx, assets2.U, { id: 'a', symbol: 'U', account: 'x', date: '2025-01-06', qty: 10, price: 100, fx: 150 });
  const s = L.summarize(ctx, assets2, ev);
  near(s.cost, 1000); near(s.value, 1200); near(s.pnl, 200); near(s.irr, 0.2, 1e-3);
});
test('ドル建て: 投信は購入日の為替で元本、現在の為替で評価額を換算（円安なら目減り）', () => {
  const ctx = { cur: 'USD', prices: { F: { rows: [['2025-01-06', 10000], ['2026-01-06', 10000]] } }, fx: [['2025-01-06', 100], ['2026-01-06', 125]], today: '2026-01-06' };
  const ev = L.expandLot(ctx, assets2.F, { id: 'a', symbol: 'F', account: 'x', date: '2025-01-06', qty: 1000000, price: 10000 });
  const s = L.summarize(ctx, assets2, ev);
  near(s.cost, 10000); near(s.value, 8000); near(s.pct, -0.2);
  const yen = L.summarize(Object.assign({}, ctx, { cur: 'JPY' }), assets2, ev);
  near(yen.pnl, 0);
});
test('ドル建て: 積立と series も換算される', () => {
  const rows = mkRows('2026-01-01', '2026-03-31', () => 10000);
  const fx = mkRows('2026-01-01', '2026-03-31', () => 150);
  const ctx = { cur: 'USD', prices: { F: { rows } }, fx, today: '2026-03-31' };
  const ev = L.expandPlan(ctx, assets2.F, { id: 'p', symbol: 'F', account: 'x', amount: 15000, day: 5, start: '2026-01', lag: 0 });
  const s = L.summarize(ctx, assets2, ev);
  near(s.cost, 300); near(s.value, 300);
  const se = L.series(ctx, assets2, ev);
  near(se[se.length - 1].value, 300); near(se[se.length - 1].cost, 300);
});
test('暗号資産: 数量＋円の購入金額で確定、評価はドル価格×為替', () => {
  const ctx = { prices: { C: { rows: [['2025-01-06', 50000], ['2026-01-04', 60000]] } }, fx: [['2025-01-06', 150], ['2026-01-02', 160]], today: '2026-01-04' };
  const ev = L.expandLot(ctx, assets2.C, { id: 'a', symbol: 'C', account: 'x', date: '2025-01-06', qty: 0.1, amount: 800000 });
  near(ev[0].cost, 800000); near(ev[0].units, 0.1); near(ev[0].costUsd, 800000 / 150); assert.equal(ev[0].est, false);
  const s = L.summarize(ctx, assets2, ev);
  near(s.value, 0.1 * 60000 * 160); // 週末は直前の為替
  const usd = L.summarize(Object.assign({}, ctx, { cur: 'USD' }), assets2, ev);
  near(usd.value, 6000); near(usd.cost, 800000 / 150);
});
test('暗号資産: 購入金額が空欄なら当日価格×為替で自動', () => {
  const ctx = { prices: { C: { rows: [['2025-01-06', 50000]] } }, fx: [['2025-01-06', 150]], today: '2025-01-06' };
  const ev = L.expandLot(ctx, assets2.C, { id: 'a', symbol: 'C', account: 'x', date: '2025-01-06', qty: 0.2 });
  near(ev[0].cost, 0.2 * 50000 * 150); assert.equal(ev[0].est, true);
});

// ---------- 売却 ----------
test('売却: 一部売却で元本は平均取得単価ぶん減り、実現損益が出る', () => {
  const ctx = { prices: { F: { rows: [['2025-01-06', 10000], ['2025-07-07', 12000], ['2026-01-06', 15000]] } }, fx: [], today: '2026-01-06' };
  const ev = L.expandAll(ctx, assets, [
    { id: 'a', kind: 'lot', symbol: 'F', account: 'x', date: '2025-01-06', qty: 1000000, price: 10000 },
    { id: 's', kind: 'sell', symbol: 'F', account: 'x', date: '2025-07-07', qty: 400000, price: null }]);
  const s = L.summarize(ctx, assets, ev, 0);
  near(s.units, 600000); near(s.cost, 600000); near(s.value, 900000); near(s.pnl, 300000);
  near(s.realized, 80000); near(s.proceeds, 480000); near(s.invested, 1000000);
  // IRR: -100万(1/6) +48万(7/7) +90万(翌1/6)
  near(s.irr, L.xirr([{ date: '2025-01-06', amount: -1000000 }, { date: '2025-07-07', amount: 480000 }, { date: '2026-01-06', amount: 900000 }]), 1e-9);
  assert.ok(s.irr > 0.38);
});
test('売却: 全量売却で保有0・元本0・IRRは売却までの実績', () => {
  const ctx = { prices: { F: { rows: [['2025-01-06', 10000], ['2026-01-06', 11000], ['2026-06-01', 9000]] } }, fx: [], today: '2026-06-01' };
  const ev = L.expandAll(ctx, assets, [
    { id: 'a', kind: 'lot', symbol: 'F', account: 'x', date: '2025-01-06', qty: 300000, price: 10000 },
    { id: 's', kind: 'sell', symbol: 'F', account: 'x', date: '2026-01-06', qty: 300000, amount: 330000 }]);
  const s = L.summarize(ctx, assets, ev, 0);
  assert.equal(s.units, 0); assert.equal(s.cost, 0); assert.equal(s.value, 0); assert.equal(s.pnl, 0);
  near(s.realized, 30000); near(s.irr, 0.10, 1e-6);
  const se = L.series(ctx, assets, ev);
  assert.equal(se[se.length - 1].value, 0); near(se[se.length - 1].cost, 0);
});
test('売却: 保有を超える数量・購入前の売却は unresolved（集計から除外）', () => {
  const ctx = { prices: { F: { rows: [['2025-01-06', 10000], ['2026-01-06', 12000]] } }, fx: [], today: '2026-01-06' };
  const lot = { id: 'a', kind: 'lot', symbol: 'F', account: 'x', date: '2025-06-02', qty: 100000, price: 10000 };
  for (const sell of [{ date: '2025-12-01', qty: 100001 }, { date: '2025-03-03', qty: 50000 }]) {
    const ev = L.expandAll(ctx, assets, [lot, Object.assign({ id: 's', kind: 'sell', symbol: 'F', account: 'x', price: 11000 }, sell)]);
    const x = ev.find((e) => e.sell);
    assert.ok(x.unresolved && x.over);
    const s = L.summarize(ctx, assets, ev);
    near(s.units, 100000); assert.equal(s.unresolved, 1); assert.equal(s.sells, 0);
  }
});
test('売却: 口座ごとに別の平均取得単価、同日の購入は売却より先', () => {
  const ctx = { prices: { F: { rows: [['2025-01-06', 10000], ['2025-06-02', 20000], ['2026-01-06', 20000]] } }, fx: [], today: '2026-01-06' };
  const ev = L.expandAll(ctx, assets, [
    { id: 's', kind: 'sell', symbol: 'F', account: 'y', date: '2025-06-02', qty: 10000, price: 20000 },
    { id: 'a', kind: 'lot', symbol: 'F', account: 'x', date: '2025-01-06', qty: 10000, price: 10000 },
    { id: 'b', kind: 'lot', symbol: 'F', account: 'y', date: '2025-06-02', qty: 10000, price: 20000 }]);
  const x = ev.find((e) => e.sell);
  assert.ok(!x.unresolved); near(x.realized, 0); // 口座yの原価2万円で売却（口座xの1万円と混ざらない）
  near(L.summarize(ctx, assets, ev).cost, 10000);
});
test('売却: 米国株はドル建ての実現損益が為替の影響を受けない', () => {
  const ctx = { prices: { U: { rows: [['2025-01-06', 100], ['2025-07-07', 150], ['2026-01-06', 150]] } },
    fx: [['2025-01-06', 100], ['2025-07-07', 160], ['2026-01-06', 160]], today: '2026-01-06' };
  const ents = [{ id: 'a', kind: 'lot', symbol: 'U', account: 'x', date: '2025-01-06', qty: 10, price: null, fx: null },
    { id: 's', kind: 'sell', symbol: 'U', account: 'x', date: '2025-07-07', qty: 4, price: null, fx: null }];
  const j = L.summarize(ctx, assets, L.expandAll(ctx, assets, ents), 0);
  near(j.realized, 4 * 150 * 160 - 4 * 100 * 100); near(j.cost, 6 * 100 * 100);
  const cu = Object.assign({}, ctx, { cur: 'USD' });
  const u = L.summarize(cu, assets, L.expandAll(cu, assets, ents), 0);
  near(u.realized, 4 * 50); near(u.cost, 600); near(u.value, 900);
});
test('売却: 積立の一部売却', () => {
  const rows = mkRows('2025-01-01', '2025-12-31', () => 10000);
  const ctx = { prices: { F: { rows } }, fx: [], today: '2025-12-31' };
  const ev = L.expandAll(ctx, assets, [
    { id: 'p', kind: 'plan', symbol: 'F', account: 'x', amount: 10000, day: 1, start: '2025-01', end: '2025-10', lag: 0, fee: 0 },
    { id: 's', kind: 'sell', symbol: 'F', account: 'x', date: '2025-11-04', qty: 50000, price: 10000 }]);
  const s = L.summarize(ctx, assets, ev, 0);
  near(s.units, 50000); near(s.cost, 50000); near(s.realized, 0); near(s.value, 50000);
});

// ---------- 非上場ファンド出資 ----------
const pfCtx = (today, fx, cur) => ({ prices: {}, fx: fx || [], today, cur: cur || 'JPY' });
test('ファンド出資: 払込・分配・NAVから TVPI/DPI/RVPI・未払込・IRR', () => {
  const fund = { id: 'p', cur: 'JPY', commitment: 1000 };
  const txs = [
    { fund: 'p', kind: 'call', date: '2024-01-01', amount: 400 },
    { fund: 'p', kind: 'dist', date: '2025-01-01', amount: 100 },
    { fund: 'p', kind: 'nav', date: '2025-12-31', amount: 500 }];
  const s = L.pfSummary(pfCtx('2026-01-01'), fund, txs);
  near(s.called, 400); near(s.distributed, 100); near(s.nav, 500); near(s.unfunded, 600); near(s.calledPct, 0.4);
  near(s.tvpi, 1.5); near(s.dpi, 0.25); near(s.rvpi, 1.25); near(s.pnl, 200); near(s.pct, 0.5);
  assert.equal(s.navEst, false); assert.equal(s.navDate, '2025-12-31');
  near(s.irr, L.xirr([{ date: '2024-01-01', amount: -400 }, { date: '2025-01-01', amount: 100 }, { date: '2026-01-01', amount: 500 }]), 1e-9);
});
test('ファンド出資: 1年で1.1倍ならIRRは年率10%', () => {
  const s = L.pfSummary(pfCtx('2026-01-01'), { id: 'p', cur: 'JPY', commitment: null },
    [{ fund: 'p', kind: 'call', date: '2025-01-01', amount: 100 }, { fund: 'p', kind: 'nav', date: '2026-01-01', amount: 110 }]);
  near(s.irr, 0.10, 1e-6); assert.equal(s.unfunded, null); assert.equal(s.commitment, null);
});
test('ファンド出資: NAV報告後の払込・分配は評価額に加減（推定）、NAVなしは払込−分配', () => {
  const fund = { id: 'p', cur: 'JPY', commitment: 1000 };
  const base = [{ fund: 'p', kind: 'call', date: '2024-01-01', amount: 400 }];
  let s = L.pfSummary(pfCtx('2024-06-01'), fund, base);
  near(s.nav, 400); assert.equal(s.navEst, true); near(s.tvpi, 1);
  const txs = base.concat([
    { fund: 'p', kind: 'nav', date: '2024-12-31', amount: 450 },
    { fund: 'p', kind: 'call', date: '2025-02-01', amount: 200 },
    { fund: 'p', kind: 'dist', date: '2025-03-01', amount: 50 }]);
  s = L.pfSummary(pfCtx('2025-06-01'), fund, txs);
  near(s.nav, 600); assert.equal(s.navEst, true); near(s.called, 600); near(s.unfunded, 400);
});
test('ファンド出資: 同日の払込はNAVに反映済みとして二重に足さない（入力順に依らない）', () => {
  const fund = { id: 'p', cur: 'JPY' };
  const txs = [{ fund: 'p', kind: 'nav', date: '2025-03-31', amount: 300 }, { fund: 'p', kind: 'call', date: '2025-03-31', amount: 100 },
    { fund: 'p', kind: 'call', date: '2024-03-31', amount: 200 }];
  const st = L.pfState(txs, '2025-12-31');
  near(st.value, 300); near(st.called, 300); assert.equal(st.est, false);
});
test('ファンド出資: 分配が評価額を上回っても評価額は0未満にしない', () => {
  const st = L.pfState([{ kind: 'call', date: '2024-01-01', amount: 100 }, { kind: 'dist', date: '2025-01-01', amount: 250 }], '2025-06-01');
  near(st.value, 0); near(st.distributed, 250);
});
test('ファンド出資: 米ドル建ては払込日の為替で元本、現在の為替で評価額（手入力の為替を優先）', () => {
  const fx = [['2024-01-01', 140], ['2025-01-01', 150], ['2026-01-01', 160]];
  const fund = { id: 'u', cur: 'USD', commitment: 1000 };
  const txs = [
    { fund: 'u', kind: 'call', date: '2024-01-01', amount: 100 },
    { fund: 'u', kind: 'call', date: '2025-01-01', amount: 100, fx: 155 },
    { fund: 'u', kind: 'nav', date: '2025-12-31', amount: 300 }];
  const j = L.pfSummary(pfCtx('2026-01-01', fx), fund, txs);
  near(j.called, 100 * 140 + 100 * 155); near(j.nav, 300 * 160); near(j.unfunded, 800 * 160); near(j.commitment, 1000 * 160);
  near(j.tvpi, 48000 / 29500);
  const u = L.pfSummary(pfCtx('2026-01-01', fx, 'USD'), fund, txs);
  near(u.called, 200); near(u.nav, 300); near(u.tvpi, 1.5);
  const n = L.pfSummary(pfCtx('2026-01-01', fx), fund, txs, 'USD'); // 表示通貨に依らずファンド通貨建てを指定
  near(n.tvpi, 1.5); assert.equal(n.cur, 'USD');
});
test('ファンド出資: 円建てファンドのドル表示は各日の為替で換算', () => {
  const fx = [['2025-01-01', 100], ['2026-01-01', 200]];
  const s = L.pfSummary(pfCtx('2026-01-01', fx, 'USD'), { id: 'p', cur: 'JPY' },
    [{ fund: 'p', kind: 'call', date: '2025-01-01', amount: 10000 }, { fund: 'p', kind: 'nav', date: '2026-01-01', amount: 10000 }]);
  near(s.called, 100); near(s.nav, 50); near(s.tvpi, 0.5);
});
test('ファンド出資: 為替がない日の入力は missing（黙って0円にしない）', () => {
  const s = L.pfSummary(pfCtx('2026-01-01', [['2025-06-01', 150]]), { id: 'u', cur: 'USD' },
    [{ fund: 'u', kind: 'call', date: '2024-01-01', amount: 100 }]);
  assert.equal(s.missing, true); assert.equal(s.tvpi, null); assert.equal(s.irr, null); assert.equal(s.pnl, null);
});
test('ファンド出資: 合算は全ファンドの資金の出入りを合わせたIRR・倍率', () => {
  const funds = [{ id: 'a', cur: 'JPY', commitment: 500 }, { id: 'b', cur: 'JPY', commitment: null }];
  const txs = [
    { fund: 'a', kind: 'call', date: '2025-01-01', amount: 100 }, { fund: 'a', kind: 'nav', date: '2026-01-01', amount: 120 },
    { fund: 'b', kind: 'call', date: '2025-01-01', amount: 100 }, { fund: 'b', kind: 'nav', date: '2026-01-01', amount: 100 }];
  const t = L.pfTotal(pfCtx('2026-01-01'), funds, txs);
  near(t.nav, 220); near(t.called, 200); near(t.tvpi, 1.1); near(t.irr, 0.10, 1e-6); near(t.unfunded, 400); near(t.pnl, 20);
});
test('ファンド出資: 推移は初回入力日・各月末・今日、最終点は pfSummary と一致', () => {
  const fund = { id: 'p', cur: 'JPY' };
  const txs = [{ fund: 'p', kind: 'call', date: '2025-01-15', amount: 100 }, { fund: 'p', kind: 'nav', date: '2025-02-28', amount: 130 },
    { fund: 'p', kind: 'dist', date: '2025-03-10', amount: 30 }];
  const c = pfCtx('2025-03-20');
  const se = L.pfSeries(c, fund, txs);
  assert.deepEqual(se.map((p) => p.date), ['2025-01-15', '2025-01-31', '2025-02-28', '2025-03-20']);
  assert.deepEqual(se.map((p) => p.nav), [100, 100, 130, 100]);
  assert.deepEqual(se.map((p) => p.distributed), [0, 0, 0, 30]);
  near(se[3].nav, L.pfSummary(c, fund, txs).nav);
});
test('ファンド出資: キャリー分（払込なし）は見込み額と受取の合計が出て、倍率・IRRは出ない', () => {
  const fund = { id: 'p', cur: 'JPY', commitment: 1000 };
  const carry = [{ fund: 'p', part: 'carry', kind: 'nav', date: '2025-06-30', amount: 100 }, { fund: 'p', part: 'carry', kind: 'dist', date: '2025-09-01', amount: 30 }];
  const k = L.pfSummary(pfCtx('2026-01-01'), fund, carry);
  near(k.nav, 70); near(k.distributed, 30); near(k.gross, 100); assert.equal(k.navEst, true);
  assert.equal(k.tvpi, null); assert.equal(k.irr, null); assert.equal(k.pnl, null); near(k.called, 0);
  const t = L.pfTotal(pfCtx('2026-01-01'), [fund], carry);
  near(t.gross, 100); assert.equal(t.tvpi, null);
  // 受取だけ（見込み未入力）でも評価額は0未満にならない
  near(L.pfSummary(pfCtx('2026-01-01'), fund, [carry[1]]).gross, 30);
});
test('ファンド出資: 資産合計に加える評価額はNAV基準、NAVなしは払込−分配、為替なしは外す', () => {
  const jp = { id: 'p', cur: 'JPY', commitment: 1000 }, us = { id: 'u', cur: 'USD', commitment: 100 };
  const txs = [
    { fund: 'p', kind: 'call', date: '2024-01-01', amount: 400 },
    { fund: 'p', kind: 'dist', date: '2025-01-01', amount: 100 },
    { fund: 'p', kind: 'nav', date: '2025-06-30', amount: 900 },
    { fund: 'p', kind: 'call', date: '2025-09-01', amount: 50 },
    { fund: 'u', kind: 'call', date: '2024-01-01', amount: 10 }];
  const fx = [['2024-01-01', 140], ['2025-12-31', 150]];
  const t = L.pfValueTotal(pfCtx('2026-01-01', fx), [jp, us], txs);
  near(t.value, 950 + 1500); near(t.cost, 350 + 1400); near(t.pnl, 700); assert.equal(t.missing, false); assert.equal(t.items.length, 2);
  const m = L.pfValueTotal(pfCtx('2026-01-01'), [jp, us], txs);
  near(m.value, 950); assert.equal(m.missing, true);
});
