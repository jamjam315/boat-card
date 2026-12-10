// 昇級ボーダーウォッチのX投稿(scripts/x_kyusoku_watch.py)と、出走ペースの計算
// (build_player_career.py)のテスト。
//   node --test tests/x-kyusoku-watch.test.mjs   (python が要る)
//
// 守りたいのは「期が替わった直後に、圏内 0人・数走だけの首位を投稿しない」。
// 2026-11-01 の期替わりから毎晩「圏内: B1 0人／B2 0人」「新首位は…（2走）」と
// 出ていた(出走70回は6か月ぶんの合計なので、期の序盤は誰も届かない)。
// 投稿は必ず --dry-run。認証情報はダミー(x_post は dry-run でも有無だけ確かめる)。
import { test } from "node:test";
import assert from "node:assert";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PY = process.platform === "win32" ? "python" : "python3";
const ENV = {
  ...process.env, PYTHONIOENCODING: "utf-8",
  X_API_KEY: "dummy", X_API_KEY_SECRET: "dummy", X_ACCESS_TOKEN: "dummy", X_ACCESS_TOKEN_SECRET: "dummy",
};

function py(code) {
  return execFileSync(PY, ["-c", code], { cwd: ROOT, encoding: "utf-8", env: ENV }).replace(/\r\n/g, "\n");
}

// ---- kyusoku.json と状態ファイルを手で組む ----
// 勝率は割り切れない値にする(JSON.stringify は 7.0 を 7 と書いてしまい、Python が書く本物と形が変わる)。
function row(toban, name, rank, rate, starts, okPace, ok = false) {
  const r = { toban, name, class: "B1", rate, starts, top2_rate: 50.0, top3_rate: 60.0,
    ok_starts: ok, ok_top2: true, ok_top3: true, ok, rank };
  if (okPace !== undefined) r.ok_pace = okPace;
  return r;
}
function doc(dataTo, b1, b2 = [], { pace = true } = {}) {
  const d = {
    generated_at: dataTo + "T01:00:00", data_to: dataTo,
    period: { from: "2026-11-01", to: "2027-04-30" },
    border: { total_players: 1658, a_seats_total: 664, border_rate_estimate: null, qualified_count: 0 },
    b1, b2,
  };
  if (pace) d.pace = { days_elapsed: 39, days_total: 181, b1_starts: 16, b2_starts: 11 };
  return d;
}
function state(dataTo, b1, { basis } = {}) {
  const s = { data_to: dataTo, last_posted_date: "2026-12-01", border_rate_estimate: null, b1, b2: {} };
  if (basis) s.basis = basis;
  return s;
}
// スクリプトを dry-run で1回動かす。{out, text(送る本文。無ければ null), state(保存後)} を返す。
function run(kyusoku, st, today) {
  const dir = mkdtempSync(join(tmpdir(), "kyusoku-watch-"));
  const kp = join(dir, "kyusoku.json"), sp = join(dir, "state.json");
  writeFileSync(kp, JSON.stringify(kyusoku));
  writeFileSync(sp, JSON.stringify(st));
  const out = execFileSync(PY, [join(ROOT, "scripts", "x_kyusoku_watch.py"),
    "--dry-run", "--kyusoku", kp, "--state", sp, "--today", today],
    { encoding: "utf-8", env: ENV }).replace(/\r\n/g, "\n");
  const m = /送る本文 ここから\n([\s\S]*?)\n\[x_post\] 送る本文 ここまで/.exec(out);
  const n = /文字数: (\d+)\/280/.exec(out);
  return { out, text: m ? m[1] : null, len: n ? Number(n[1]) : null,
    state: JSON.parse(readFileSync(sp, "utf8")) };
}

// ---------------------------------------------------------------- ビルド側

test("出走ペース: 経過日数の按分(切り上げ)・下限10走・期末は本来の要件と一致", () => {
  const out = JSON.parse(py(`
import json, build_player_career as b
d = b.kyusoku_days
p = b.kyusoku_pace_starts
print(json.dumps({
  "days": d("2026-11-01", "2027-04-30", "2026-12-09"),
  "nodata": d("2026-11-01", "2027-04-30", None),
  "first": d("2026-11-01", "2027-04-30", "2026-11-01"),
  "last": d("2026-11-01", "2027-04-30", "2027-04-30"),
  "zenki": d("2026-05-01", "2026-10-31", "2026-08-27"),
  "b1_39": p(70, 39, 181), "b2_39": p(50, 39, 181),
  "b1_early": p(70, 3, 181), "b2_early": p(50, 3, 181), "b1_zero": p(70, 0, 181),
  "b1_end": p(70, 181, 181), "b2_end": p(50, 181, 181),
  "b1_mid": p(70, 119, 184),
}))`));
  assert.deepStrictEqual(out.days, [39, 181]);       // 11/1〜12/9 は39日目。後期は181日
  assert.deepStrictEqual(out.nodata, [0, 181]);
  assert.deepStrictEqual(out.first, [1, 181]);
  assert.deepStrictEqual(out.last, [181, 181]);
  assert.deepStrictEqual(out.zenki, [119, 184]);     // 前期(5/1〜10/31)は184日
  assert.strictEqual(out.b1_39, 16);                 // 70*39/181 = 15.08 → 16
  assert.strictEqual(out.b2_39, 11);                 // 50*39/181 = 10.77 → 11
  assert.strictEqual(out.b1_early, 10);              // 期の頭は下限(1〜2走の選手を数えない)
  assert.strictEqual(out.b2_early, 10);
  assert.strictEqual(out.b1_zero, 10);
  assert.strictEqual(out.b1_end, 70);                // 期末は本来の要件そのもの
  assert.strictEqual(out.b2_end, 50);
  assert.strictEqual(out.b1_mid, 46);                // 70*119/184 = 45.27 → 46
});

// ---------------------------------------------------------------- 投稿側

test("期の序盤: 圏内ペースの人数が出て、0人とは書かない(圏内入り)", () => {
  const prev = state("2026-12-08", {
    "1001": { ok: false, rank: 1 }, "1002": { ok: true, rank: 2 }, "1003": { ok: false, rank: 3 },
  }, { basis: "pace" });
  const d = doc("2026-12-09", [
    row("1001", "二走太郎", 1, 8.5, 2, false),         // 数走で勝率だけ高い。圏内ではない
    row("1002", "先頭花子", 2, 7.9, 20, true),
    row("1003", "浮上次郎", 3, 7.05, 16, true),          // 今回ペースに届いた
  ]);
  const r = run(d, prev, "2026-12-10");
  assert.ok(r.text, "投稿する: " + r.out);
  assert.match(r.text, /浮上次郎選手、B1→A2の昇級圏内ペースに浮上。/);
  assert.match(r.text, /圏内ペース: B1 2人／B2 0人/);
  assert.match(r.text, /B1 16走〜／B2 11走〜/);
  assert.ok(!/B1 0人/.test(r.text), "B1 0人と書かない");
  assert.ok(!r.text.includes("出走70回以上"), "0/664人の行を出さない");
  // 出走70回にはまだ届いていないので「3要件クリア」と言い切らない
  assert.ok(!r.text.includes("3要件クリア"), r.text);
  assert.match(r.text, /勝率7\.05・16走で出走ペース・2連対率・3連対率をクリア✅/);
  assert.ok(!r.text.includes("二走太郎"));
  assert.ok(r.len <= 280, `長さ ${r.len}`);
  assert.strictEqual(r.state.basis, "pace");
  assert.deepStrictEqual(r.state.b1["1003"], { ok: true, rank: 3 });
});

test("首位交代は圏内ペースの選手の中で見る(数走だけの勝率1位が入れ替わっても投稿しない)", () => {
  const prev = state("2026-12-08", {
    "1001": { ok: false, rank: 1 }, "1002": { ok: true, rank: 2 }, "1003": { ok: true, rank: 3 },
  }, { basis: "pace" });
  // 勝率1位(圏外)だけが入れ替わった。圏内の首位は 1002 のまま。水曜なので週次も無い。
  const same = run(doc("2026-12-09", [
    row("1009", "新顔一郎", 1, 9.0, 1, false),
    row("1002", "先頭花子", 2, 7.9, 20, true),
    row("1003", "浮上次郎", 3, 7.05, 16, true),
  ]), prev, "2026-12-09");
  assert.strictEqual(same.text, null, same.out);
  assert.match(same.out, /伝えるほどの変化がありませんでした/);

  // 圏内の首位が 1002 → 1003 に替わった
  const changed = run(doc("2026-12-09", [
    row("1009", "新顔一郎", 1, 9.0, 1, false),
    row("1003", "浮上次郎", 2, 8.05, 18, true),
    row("1002", "先頭花子", 3, 7.9, 20, true),
  ]), prev, "2026-12-09");
  assert.match(changed.text, /B1→A2の圏内ペースで首位交代。\n新首位は浮上次郎選手（勝率8\.05・18走）。/);
  assert.match(changed.text, /圏内ペース: B1 2人／B2 0人/);
  assert.ok(changed.len <= 280);
});

test("数え方が替わった回(従来の状態 → ペース入りのデータ)は、取り直しだけで投稿しない", () => {
  // 修正前に保存された状態: basis が無く、全員 ok=false。
  const prev = state("2026-12-09", {
    "1001": { ok: false, rank: 1 }, "1002": { ok: false, rank: 2 }, "1003": { ok: false, rank: 3 },
  });
  const d = doc("2026-12-10", [
    row("1001", "二走太郎", 1, 8.5, 2, false),
    row("1002", "先頭花子", 2, 7.9, 20, true),
    row("1003", "浮上次郎", 3, 7.05, 16, true),
  ]);
  // 日曜(週次まとめの日)でも出さない
  for (const today of ["2026-12-11", "2026-12-13"]) {
    const r = run(d, prev, today);
    assert.strictEqual(r.text, null, "全員を圏内入りとして投げない: " + r.out);
    assert.match(r.out, /圏内の数え方が前回の状態と違う/);
    assert.strictEqual(r.state.basis, "pace");
    assert.strictEqual(r.state.last_posted_date, "2026-12-01", "投稿済みの日付は動かさない");
    assert.deepStrictEqual(r.state.b1["1002"], { ok: true, rank: 2 });
  }
});

test("ペースの無い古い形式で全員が圏外のとき: 首位交代も日曜まとめも投稿しない(0人を知らせない)", () => {
  const prev = state("2026-12-08", { "1001": { ok: false, rank: 1 }, "1002": { ok: false, rank: 2 } });
  const d = doc("2026-12-09", [
    row("1002", "先頭花子", 1, 8.05, 20, undefined),      // 勝率1位が入れ替わっている
    row("1001", "二走太郎", 2, 7.5, 2, undefined),
  ], [], { pace: false });
  const wed = run(d, prev, "2026-12-09");
  assert.strictEqual(wed.text, null, wed.out);
  const sun = run(d, prev, "2026-12-13");
  assert.strictEqual(sun.text, null, sun.out);
  assert.match(sun.out, /圏内がまだ0人のため、まとめは投稿しません/);
  assert.strictEqual(sun.state.basis, "starts");
});

test("古い形式で圏内が居るとき(期の後半と同じ形)は、従来どおりの文面", () => {
  const prev = state("2026-10-23", { "1001": { ok: true, rank: 1 }, "1002": { ok: false, rank: 2 } });
  const d = doc("2026-10-24", [
    row("1001", "先頭花子", 1, 7.9, 120, undefined, true),
    row("1002", "浮上次郎", 2, 7.05, 71, undefined, true),
  ], [], { pace: false });
  d.border.qualified_count = 850; d.border.border_rate_estimate = 5.46;
  prev.border_rate_estimate = 5.46;
  const r = run(d, prev, "2026-10-24");
  assert.match(r.text, /浮上次郎選手、B1→A2の昇級圏内に浮上。\n勝率7\.05・71走で3要件クリア✅\n圏内: B1 2人／B2 0人\n※出走70回以上 850\/664人/);
});

test("日曜まとめ: 上位は圏内ペースの選手から選ぶ", () => {
  const b1 = { "1001": { ok: false, rank: 1 }, "1002": { ok: true, rank: 2 }, "1003": { ok: true, rank: 3 } };
  const r = run(doc("2026-12-12", [
    row("1001", "二走太郎", 1, 8.5, 2, false),
    row("1002", "先頭花子", 2, 7.9, 20, true),
    row("1003", "浮上次郎", 3, 7.05, 16, true),
  ]), state("2026-12-11", b1, { basis: "pace" }), "2026-12-13");
  assert.match(r.text, /B1→A2 圏内ペースの上位2名\n1位 先頭花子 7\.9／2位 浮上次郎 7\.05\n圏内ペース: B1 2人／B2 0人/);
  assert.ok(!r.text.includes("二走太郎"));
  assert.ok(r.len <= 280);
});

test("圏外に落ちた選手の名前は出さない(人数にだけ反映する)", () => {
  const prev = state("2026-12-08", {
    "1002": { ok: true, rank: 1 }, "1003": { ok: true, rank: 2 }, "1004": { ok: false, rank: 3 },
  }, { basis: "pace" });
  const r = run(doc("2026-12-09", [
    row("1002", "先頭花子", 1, 7.9, 20, true),
    row("1003", "陥落三郎", 2, 7.05, 15, false),          // ペースから外れた
    row("1004", "浮上次郎", 3, 6.8, 16, true),
  ]), prev, "2026-12-09");
  assert.ok(r.text && r.text.includes("浮上次郎"));
  assert.ok(!r.text.includes("陥落三郎"));
});
