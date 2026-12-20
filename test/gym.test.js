'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, plain, jst, webhookBody, SECRET } = require('./harness');

function post(env, body, now) {
  return plain(env.ctx.handleGymWebhook_(body, now));
}

/* ---------- 判定表 ---------- */

test('判定表 decideGymAction_', () => {
  const { ctx } = createEnv();
  const d = (cur, entry, mode) => plain(ctx.decideGymAction_(cur, entry, mode));
  const seen = { gymSeen: true, autoValue: null };
  // 通知あり
  assert.deepEqual(d(null, seen, 'webhook'), { action: 'write', value: 1, reason: 'gym_detected' });
  assert.equal(d(1, seen, 'webhook').action, 'none');
  assert.deepEqual(d(0, { gymSeen: true, autoValue: 0 }, 'webhook'), { action: 'write', value: 1, reason: 'late_notification' });
  assert.equal(d(0, seen, 'webhook').reason, 'manual_override', '台帳にない0は手動');
  assert.equal(d(null, { gymSeen: true, autoValue: 1 }, 'webhook').reason, 'manual_override', '自動の1を手で消した');
  assert.equal(d(0, { gymSeen: true, autoValue: 1 }, 'finalize').reason, 'manual_override', '自動の1を手で0にした');
  // 通知なし（確定処理）
  assert.deepEqual(d(null, null, 'finalize'), { action: 'write', value: 0, reason: 'no_gym_detected' });
  assert.equal(d(1, null, 'finalize').action, 'none');
  assert.equal(d(null, { blockZero: { reason: 'X' } }, 'finalize').reason, 'blocked_by_error');
  assert.equal(d(null, { autoValue: 0 }, 'finalize').reason, 'manual_override', '自動の0を手で空欄にした');
  assert.equal(d(null, null, 'webhook').action, 'none');
});

/* ---------- Webhook ---------- */

test('Webhook: 認証失敗は何も書かない', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  const now = jst('2026-12-06T07:20:00');
  assert.equal(post(env, webhookBody({ secret: 'wrong' }), now).error, 'UNAUTHORIZED');
  assert.equal(post(env, JSON.stringify({ event: 'gym_checkin' }), now).error, 'UNAUTHORIZED');
  assert.equal(post(env, 'not json', now).error, 'BAD_REQUEST');
  assert.equal(env.notion.calls.length, 0);
  assert.equal(Object.keys(env.userProps.data).length, 0, '認証前は状態ストアに書かない');
});

test('Webhook: シークレット未設定なら全拒否', () => {
  const env = createEnv({ scriptProps: { WEBHOOK_SECRET: '' } });
  assert.equal(post(env, webhookBody(), jst('2026-12-06T07:20:00')).error, 'NOT_CONFIGURED');
});

test('Webhook: 接続時刻の日本時間の日付を 1 にする', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-05');
  env.notion.addPage('2026-12-06');
  // 0:30 JST の接続は 12/6 扱い（UTCでは12/5）
  const r = post(env, webhookBody({ timestamp: '2026-12-06T00:30:00+09:00' }), jst('2026-12-06T00:30:05'));
  assert.equal(r.ok, true);
  assert.equal(r.date, '2026-12-06');
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
  assert.equal(env.notion.gymOf('2026-12-05'), null);
  const entry = plain(env.ctx.ledgerGet_('2026-12-06'));
  assert.equal(entry.autoValue, 1);
  assert.equal(entry.gymSeen, true);
});

test('Webhook: 再接続による重複通知でも 1 のまま、書き込みは1回だけ', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  for (let i = 0; i < 3; i++) {
    const r = post(env, webhookBody({ timestamp: '2026-12-06T19:0' + i + ':00+09:00' }), jst('2026-12-06T19:0' + i + ':05'));
    assert.equal(r.ok, true);
  }
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
  assert.equal(env.notion.patches().length, 1);
  assert.equal(plain(env.ctx.ledgerGet_('2026-12-06')).seenCount, 3);
});

test('Webhook: timestamp がなければ受信時刻を使う', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  const r = post(env, webhookBody(), jst('2026-12-06T07:00:00'));
  assert.equal(r.date, '2026-12-06');
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
});

test('Webhook: 遅れて届いた通知は接続時刻の日付に反映', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-05');
  env.notion.addPage('2026-12-06');
  const r = post(env, webhookBody({ timestamp: '2026-12-05T23:50:00+09:00' }), jst('2026-12-06T00:20:00'));
  assert.equal(r.date, '2026-12-05');
  assert.equal(env.notion.gymOf('2026-12-05'), 1);
  assert.equal(env.notion.gymOf('2026-12-06'), null);
});

test('Webhook: 過去日のDailyが0件ならエラー、作成・更新しない。翌朝の0確定もされず再試行される', () => {
  const env = createEnv();
  // 前日の接続が遅れて届いたが、前日のDailyがない
  const r = post(env, webhookBody({ timestamp: '2026-12-06T19:00:00+09:00' }), jst('2026-12-07T07:00:05'));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'NO_DAILY_PAGE');
  assert.equal(env.notion.pages.length, 0);
  assert.equal(env.notion.patches().length, 0);
  const entry = plain(env.ctx.ledgerGet_('2026-12-06'));
  assert.equal(entry.gymSeen, true);
  assert.equal(entry.lastError.code, 'NO_DAILY_PAGE');

  // 後でDailyが作られた → 翌朝の確定処理で 0 ではなく 1 になる
  env.notion.addPage('2026-12-06');
  const f = plain(env.ctx.finalizeGym_(jst('2026-12-08T05:10:00')));
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
  assert.equal(f.results.find((x) => x.date === '2026-12-06').reason, 'gym_detected');
  assert.equal(plain(env.ctx.ledgerGet_('2026-12-06')).lastError, null);
});

test('Webhook: 当日のDailyが作られる前（深夜）の通知は受付済み、その朝の確定処理で 1 になる', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-05', { gym: 1 });
  // 12/6 1:00 にジム。12/6 の Daily はまだない
  const r = post(env, webhookBody({ timestamp: '2026-12-06T01:00:00+09:00' }), jst('2026-12-06T01:00:05'));
  assert.deepEqual(r, { ok: true, date: '2026-12-06', action: 'queued', reason: 'daily_not_created_yet' });
  assert.equal(env.notion.pages.length, 1, 'Dailyは作らない');
  assert.equal(env.notion.patches().length, 0);
  assert.equal(plain(env.ctx.ledgerGet_('2026-12-06')).gymSeen, true);

  // Notion が Daily を作った後、同じ朝 5時の確定処理で当日分も反映
  env.notion.addPage('2026-12-06');
  const f = plain(env.ctx.finalizeGym_(jst('2026-12-06T05:10:00')));
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
  const today = f.results.find((x) => x.date === '2026-12-06');
  assert.equal(today.reason, 'gym_detected');
  assert.equal(plain(env.ctx.ledgerGet_('2026-12-06')).autoValue, 1);
  // 翌朝の確定処理では何もしない（1 のまま）
  env.notion.addPage('2026-12-07');
  env.ctx.finalizeGym_(jst('2026-12-07T05:10:00'));
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
  assert.equal(env.notion.patches().length, 1, '書いたのは 12/6 の 1 だけ');
});

test('確定: 当日のDailyが朝になってもなければエラー（失敗通知）', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-03', { gym: 0 });
  env.notion.addPage('2026-12-04', { gym: 0 });
  env.notion.addPage('2026-12-05', { gym: 0 });
  post(env, webhookBody({ timestamp: '2026-12-06T01:00:00+09:00' }), jst('2026-12-06T01:00:05'));
  const f = plain(env.ctx.finalizeGym_(jst('2026-12-06T05:10:00')));
  assert.deepEqual(f.errors.map((e) => [e.date, e.code]), [['2026-12-06', 'NO_DAILY_PAGE']]);
});

test('Webhook: Dailyが複数件ならエラー、どれも更新しない', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  env.notion.addPage('2026-12-06');
  const r = post(env, webhookBody(), jst('2026-12-06T07:00:00'));
  assert.equal(r.error, 'MULTIPLE_DAILY_PAGES');
  assert.equal(env.notion.patches().length, 0);
  // 翌朝も複数件のままなら空欄のままエラー
  const f = plain(env.ctx.finalizeGym_(jst('2026-12-07T05:10:00')));
  assert.equal(f.errors.find((x) => x.date === '2026-12-06').code, 'MULTIPLE_DAILY_PAGES');
  assert.deepEqual(env.notion.page('2026-12-06').map((p) => p.gym), [null, null]);
});

test('Webhook: 不正・未来のタイムスタンプは受信日の0確定を止める', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  let r = post(env, webhookBody({ timestamp: '昨日の夜' }), jst('2026-12-06T20:00:00'));
  assert.equal(r.error, 'INVALID_TIMESTAMP');
  assert.equal(env.notion.patches().length, 0);
  const f = plain(env.ctx.finalizeGym_(jst('2026-12-07T05:10:00')));
  assert.equal(env.notion.gymOf('2026-12-06'), null, '空欄のまま');
  assert.equal(f.errors.find((x) => x.date === '2026-12-06').code, 'BLOCKED_BY_ERROR');

  const env2 = createEnv();
  env2.notion.addPage('2026-12-06');
  r = post(env2, webhookBody({ timestamp: '2026-12-06T21:00:00+09:00' }), jst('2026-12-06T20:00:00'));
  assert.equal(r.error, 'FUTURE_TIMESTAMP');
});

test('Webhook: 古すぎる通知・運用開始前の通知は反映しない', () => {
  const env = createEnv();
  env.notion.addPage('2026-11-20');
  assert.equal(post(env, webhookBody({ timestamp: '2026-11-20T07:00:00+09:00' }), jst('2026-12-06T07:00:00')).error, 'EVENT_TOO_OLD');
  const env2 = createEnv({ scriptProps: { GYM_START_DATE: '2026-12-10' } });
  env2.notion.addPage('2026-12-06');
  const r = post(env2, webhookBody(), jst('2026-12-06T07:00:00'));
  assert.equal(r.reason, 'before_start_date');
  assert.equal(env2.notion.patches().length, 0);
});

test('Webhook: 手動で入れた0は上書きしない', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06', { gym: 0 });
  const r = post(env, webhookBody(), jst('2026-12-06T07:00:00'));
  assert.equal(r.reason, 'manual_override');
  assert.equal(env.notion.gymOf('2026-12-06'), 0);
  assert.equal(env.notion.patches().length, 0);
});

test('Webhook: 0確定後に遅れて通知が届いたら 1 に訂正', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  env.ctx.finalizeGym_(jst('2026-12-07T05:10:00'));
  assert.equal(env.notion.gymOf('2026-12-06'), 0);
  const r = post(env, webhookBody({ timestamp: '2026-12-06T22:00:00+09:00' }), jst('2026-12-07T08:00:00'));
  assert.equal(r.reason, 'late_notification');
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
});

test('Webhook: 0確定後に人が 0 を 1→0 と直していたら遅延通知でも触らない', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  post(env, webhookBody({ timestamp: '2026-12-06T10:00:00+09:00' }), jst('2026-12-06T10:00:01'));
  env.notion.page('2026-12-06')[0].gym = 0; // 人が手で0に修正
  const r = post(env, webhookBody({ timestamp: '2026-12-06T10:30:00+09:00' }), jst('2026-12-06T10:30:01'));
  assert.equal(r.reason, 'manual_override');
  assert.equal(env.notion.gymOf('2026-12-06'), 0);
});

test('Webhook: ロック待ちで失敗しても通知は失われず、翌朝の処理で 1 になる', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  env.lock.available = false;
  const r = post(env, webhookBody(), jst('2026-12-06T07:00:00'));
  assert.equal(r.ok, true);
  assert.equal(r.action, 'queued');
  assert.equal(env.notion.patches().length, 0);
  env.lock.available = true;
  env.ctx.finalizeGym_(jst('2026-12-07T05:10:00'));
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
});

test('Webhook: Notion障害で書けなくても翌朝の処理で再試行して 1 にする', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  env.notion.failWhen((m) => m === 'patch', 503, 10);
  const r = post(env, webhookBody(), jst('2026-12-06T07:00:00'));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'NOTION_HTTP_ERROR');
  env.notion.failures = [];
  env.ctx.finalizeGym_(jst('2026-12-07T05:10:00'));
  assert.equal(env.notion.gymOf('2026-12-06'), 1);
});

test('Webhook: 旧シークレット（切替期間中）でも受け付ける', () => {
  const env = createEnv({ scriptProps: { WEBHOOK_SECRET: 'new-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxx', WEBHOOK_SECRET_PREVIOUS: SECRET } });
  env.notion.addPage('2026-12-06');
  assert.equal(post(env, webhookBody(), jst('2026-12-06T07:00:00')).ok, true);
});

test('doPost: JSONを返し、例外も ok:false で返す', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-06');
  const out = env.ctx.doPost({ postData: { contents: webhookBody() } });
  assert.equal(out.mime, 'JSON');
  assert.equal(typeof JSON.parse(out.getContent()).ok, 'boolean');
  const env2 = createEnv({ scriptProps: { GYM_START_DATE: '' } });
  const out2 = JSON.parse(env2.ctx.doPost({ postData: { contents: webhookBody() } }).getContent());
  assert.deepEqual(out2, { ok: false, error: 'CONFIG_MISSING' });
});

/* ---------- 翌朝の確定 ---------- */

test('確定: 前日が空欄なら 0、1 の日はそのまま', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-04', { gym: 1 });
  env.notion.addPage('2026-12-05');
  env.notion.addPage('2026-12-06'); // 当日は通知がなければ対象外（0 にしない）
  const r = plain(env.ctx.finalizeGym_(jst('2026-12-06T05:10:00')));
  assert.equal(env.notion.gymOf('2026-12-05'), 0);
  assert.equal(env.notion.gymOf('2026-12-04'), 1);
  assert.equal(env.notion.gymOf('2026-12-06'), null);
  assert.equal(r.errors.length, 1, '12/3 のDailyがない');
  assert.equal(r.errors[0].date, '2026-12-03');
});

test('確定: 再実行しても結果は同じ、書き込みも増えない', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-05');
  env.ctx.finalizeGym_(jst('2026-12-06T05:10:00'));
  env.ctx.finalizeGym_(jst('2026-12-06T05:20:00'));
  assert.equal(env.notion.gymOf('2026-12-05'), 0);
  assert.equal(env.notion.patches().length, 1);
});

test('確定: 自動の 0 を人が空欄に戻したら、以後は触らない（解除するまで）', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-05');
  env.ctx.finalizeGym_(jst('2026-12-06T05:10:00'));
  env.notion.page('2026-12-05')[0].gym = null;
  const r = plain(env.ctx.finalizeGym_(jst('2026-12-07T05:10:00')));
  assert.equal(env.notion.gymOf('2026-12-05'), null);
  assert.equal(r.results.find((x) => x.date === '2026-12-05').reason, 'manual_override');
  // 解除すると再び対象になる
  env.scriptProps.setProperty('ADMIN_TARGET_DATE', '2026-12-05');
  env.ctx.adminUnlockGymDate();
  env.ctx.finalizeGym_(jst('2026-12-07T05:20:00'));
  assert.equal(env.notion.gymOf('2026-12-05'), 0);
  assert.equal(env.scriptProps.getProperty('ADMIN_TARGET_DATE'), null);
});

test('確定: 運用開始日より前は触らない', () => {
  const env = createEnv({ scriptProps: { GYM_START_DATE: '2026-12-05' } });
  env.notion.addPage('2026-12-03');
  env.notion.addPage('2026-12-04');
  env.notion.addPage('2026-12-05');
  const r = plain(env.ctx.finalizeGym_(jst('2026-12-06T05:10:00')));
  assert.equal(env.notion.gymOf('2026-12-04'), null);
  assert.equal(env.notion.gymOf('2026-12-05'), 0);
  assert.equal(r.errors.length, 0);
});

test('確定: GYM_START_DATE 未設定なら何もしない', () => {
  const env = createEnv({ scriptProps: { GYM_START_DATE: '' } });
  env.notion.addPage('2026-12-05');
  assert.throws(() => env.ctx.finalizeGym_(jst('2026-12-06T05:10:00')), /GYM_START_DATE/);
  assert.equal(env.notion.patches().length, 0);
});

test('確定: Notion問い合わせ失敗時は何も書かず、翌日に取り戻す', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-05');
  env.notion.failWhen((m, p) => p.endsWith('/query'), 500, 10);
  assert.throws(() => env.ctx.finalizeGym_(jst('2026-12-06T05:10:00')), /500/);
  assert.equal(env.notion.gymOf('2026-12-05'), null);
  env.notion.failures = [];
  env.notion.addPage('2026-12-06');
  env.ctx.finalizeGym_(jst('2026-12-07T05:10:00'));
  assert.equal(env.notion.gymOf('2026-12-05'), 0, '遡って確定');
});

test('確定: DRY_RUN では書き込まず台帳も変えない', () => {
  const env = createEnv({ scriptProps: { DRY_RUN: 'true' } });
  env.notion.addPage('2026-12-05');
  const r = plain(env.ctx.finalizeGym_(jst('2026-12-06T05:10:00')));
  assert.equal(r.results.find((x) => x.date === '2026-12-05').action, 'dry_run');
  assert.equal(env.notion.patches().length, 0);
  assert.equal(env.ctx.ledgerGet_('2026-12-05'), null);
});

test('確定: runGymFinalize はエラーがあれば最後に例外（トリガー失敗通知のため）', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-05');
  // 12/3, 12/4 は Daily なし
  assert.throws(() => env.ctx.runGymFinalize(), /Gym確定で/);
});

test('確定: 古い台帳は保持期間を過ぎると消える', () => {
  const env = createEnv();
  env.ctx.ledgerPut_('2026-09-01', env.ctx.newLedgerEntry_());
  env.notion.addPage('2026-12-05');
  env.notion.addPage('2026-12-04');
  env.notion.addPage('2026-12-03');
  env.ctx.finalizeGym_(jst('2026-12-06T05:10:00'));
  assert.equal(env.ctx.ledgerGet_('2026-09-01'), null);
});

test('プロパティ名の絵文字の異体字セレクタ違いを吸収、型違いはエラー', () => {
  const env = createEnv({ notion: { gymName: '🏋️ Gym' } }); // U+FE0F 付き
  env.notion.addPage('2026-12-06');
  const r = post(env, webhookBody(), jst('2026-12-06T07:00:00'));
  assert.equal(r.ok, true);
  assert.equal(env.notion.gymOf('2026-12-06'), 1);

  const env2 = createEnv();
  env2.notion.schemaOverride = {
    Date: { type: 'date' }, '🏋 Gym': { type: 'checkbox' }, 'GitHub Contributions': { type: 'number' },
  };
  env2.notion.addPage('2026-12-06');
  assert.equal(post(env2, webhookBody(), jst('2026-12-06T07:00:00')).error, 'NOTION_SCHEMA_ERROR');
});

test('Webhook: DRY_RUN では Notion も台帳も変えない（試し送信が本番に残らない）', () => {
  const env = createEnv({ scriptProps: { DRY_RUN: 'true' } });
  env.notion.addPage('2026-12-06');
  const r = post(env, webhookBody(), jst('2026-12-06T07:00:00'));
  assert.deepEqual(r, { ok: true, date: '2026-12-06', action: 'dry_run', reason: 'gym_detected' });
  post(env, webhookBody({ timestamp: 'bad' }), jst('2026-12-06T07:00:00'));
  assert.equal(env.notion.patches().length, 0);
  assert.deepEqual(Object.keys(env.userProps.data).filter((k) => k !== 'log:recent'), []);
  // 本番に切り替えて翌朝確定 → 試し送信は残っていないので 0
  env.scriptProps.setProperty('DRY_RUN', 'false');
  env.ctx.finalizeGym_(jst('2026-12-07T05:10:00'));
  assert.equal(env.notion.gymOf('2026-12-06'), 0);
});
