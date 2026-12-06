'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, plain } = require('./harness');

test('日本時間の日付: 日付の境目', () => {
  const { ctx } = createEnv();
  assert.equal(ctx.toJstYmd_(new Date('2026-12-05T14:59:59Z')), '2026-12-05');
  assert.equal(ctx.toJstYmd_(new Date('2026-12-05T15:00:00Z')), '2026-12-06');
});

test('ISOタイムスタンプ: ショートカットの形式を受け付け、不正は null', () => {
  const { ctx } = createEnv();
  assert.equal(ctx.parseIsoTimestamp_('2026-12-06T07:15:32+09:00').toISOString(), '2026-12-05T22:15:32.000Z');
  assert.equal(ctx.parseIsoTimestamp_('2026-12-06T07:15:32+0900').toISOString(), '2026-12-05T22:15:32.000Z');
  assert.equal(ctx.parseIsoTimestamp_('2026-12-05T22:15Z').toISOString(), '2026-12-05T22:15:00.000Z');
  assert.equal(ctx.parseIsoTimestamp_('2026-12-06 07:15'), null);
  assert.equal(ctx.parseIsoTimestamp_('2026-12-06T07:15:32'), null, 'タイムゾーンなしは拒否');
  assert.equal(ctx.parseIsoTimestamp_('2026-02-30T07:15:32+09:00'), null);
  assert.equal(ctx.parseIsoTimestamp_(12345), null);
});

test('日付計算と範囲', () => {
  const { ctx } = createEnv();
  assert.equal(ctx.addDaysYmd_('2026-12-31', 1), '2027-01-01');
  assert.equal(ctx.addDaysYmd_('2026-03-01', -1), '2026-02-28');
  assert.deepEqual(plain(ctx.ymdRange_('2026-12-30', '2027-01-02')), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.equal(ctx.isValidYmd_('2026-13-01'), false);
});

test('定数時間比較', () => {
  const { ctx } = createEnv();
  assert.equal(ctx.safeEquals_('abc', 'abc'), true);
  assert.equal(ctx.safeEquals_('abc', 'abd'), false);
  assert.equal(ctx.safeEquals_('abc', 'abcd'), false);
  assert.equal(ctx.safeEquals_('', 'a'), false);
});

test('設定: 不正な値はエラー、既定値が使われる', () => {
  const env = createEnv({ scriptProps: { GITHUB_SYNC_DAYS: 'abc' } });
  assert.throws(() => env.ctx.getConfig_(), /GITHUB_SYNC_DAYS/);
  const env2 = createEnv({ scriptProps: { GYM_START_DATE: '2026/11/01' } });
  assert.throws(() => env2.ctx.getConfig_(), /GYM_START_DATE/);
  const cfg = createEnv().ctx.getConfig_();
  assert.equal(cfg.githubSyncDays, 14);
  assert.equal(cfg.notionGymProperty, '🏋 Gym');
  assert.equal(cfg.dryRun, false);
});

test('ログのリングバッファは上限を超えない', () => {
  const { ctx, userProps } = createEnv();
  for (let i = 0; i < 100; i++) ctx.logEvent_('INFO', 't', 'x'.repeat(250) + i);
  const raw = userProps.getProperty('log:recent');
  assert.ok(raw.length <= 8000);
  const list = JSON.parse(raw);
  assert.ok(list.length <= 40);
  assert.match(list[list.length - 1].message, /99$/);
});
