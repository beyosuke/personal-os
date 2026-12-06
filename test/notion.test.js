'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEnv, plain } = require('./harness');

test('Notion: 429 は Retry-After だけ待って再試行', () => {
  const env = createEnv();
  env.notion.failWhen((m) => m === 'get', 429, 2, { 'Retry-After': '2' });
  const cfg = env.ctx.getConfig_();
  const schema = plain(env.ctx.notionResolveSchema_(cfg));
  assert.equal(schema.gym, '🏋 Gym');
  assert.deepEqual(env.sleeps, [2000, 2000]);
});

test('Notion: 401 は再試行しない', () => {
  const env = createEnv({ scriptProps: { NOTION_TOKEN: 'wrong' } });
  const cfg = env.ctx.getConfig_();
  assert.throws(() => env.ctx.notionResolveSchema_(cfg), /401/);
  assert.equal(env.notion.calls.length, 1);
});

test('Notion: 5xx が続けば諦めてエラー', () => {
  const env = createEnv();
  env.notion.failWhen(() => true, 502, 99);
  assert.throws(() => env.ctx.notionResolveSchema_(env.ctx.getConfig_()), /502/);
  assert.equal(env.notion.calls.length, 4);
});

test('Notion: ページングして全件を日付ごとにまとめる', () => {
  const env = createEnv({ notion: { pageSize: 3 } });
  for (let d = '2026-12-01'; d <= '2026-12-10'; d = env.ctx.addDaysYmd_(d, 1)) env.notion.addPage(d);
  const cfg = env.ctx.getConfig_();
  const schema = env.ctx.notionResolveSchema_(cfg);
  const byDate = plain(env.ctx.notionFetchDailyPages_(cfg, schema, '2026-12-02', '2026-12-08'));
  assert.deepEqual(Object.keys(byDate).sort(), ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08']);
  assert.ok(Object.values(byDate).every((a) => a.length === 1));
});

test('Notion: 日時付きの Date も日付部分で判定', () => {
  const env = createEnv();
  env.notion.addPage('2026-12-05T09:00:00.000+09:00');
  const cfg = env.ctx.getConfig_();
  const schema = env.ctx.notionResolveSchema_(cfg);
  const byDate = plain(env.ctx.notionFetchDailyPages_(cfg, schema, '2026-12-05', '2026-12-05'));
  assert.equal(byDate['2026-12-05'].length, 1);
});

test('トリガー: setupTriggers は何度実行しても2つだけ', () => {
  const env = createEnv();
  env.ctx.setupTriggers();
  env.ctx.setupTriggers();
  assert.deepEqual(env.triggers.map((t) => plain(t.spec)), [
    { fn: 'runGymFinalize', everyDays: 1, hour: 5, tz: 'Asia/Tokyo' },
    { fn: 'runGitHubSync', everyDays: 1, hour: 6, tz: 'Asia/Tokyo' },
  ]);
});

test('シークレット: 生成・入れ替え・旧シークレット削除', () => {
  const env = createEnv({ scriptProps: { WEBHOOK_SECRET: '' } });
  env.scriptProps.deleteProperty('WEBHOOK_SECRET');
  env.ctx.generateWebhookSecret();
  const s1 = env.scriptProps.getProperty('WEBHOOK_SECRET');
  assert.match(s1, /^[0-9a-f]{64}$/);
  assert.throws(() => env.ctx.generateWebhookSecret(), /設定済み/);
  env.ctx.rotateWebhookSecret();
  assert.equal(env.scriptProps.getProperty('WEBHOOK_SECRET_PREVIOUS'), s1);
  assert.notEqual(env.scriptProps.getProperty('WEBHOOK_SECRET'), s1);
  env.ctx.clearPreviousWebhookSecret();
  assert.equal(env.scriptProps.getProperty('WEBHOOK_SECRET_PREVIOUS'), null);
  assert.ok(env.logs.every(([, m]) => !String(m).includes(s1)), 'シークレットをログに出さない');
});

test('ソースにトークンらしき文字列が埋め込まれていない', () => {
  const dir = path.join(__dirname, '..', 'src');
  for (const f of fs.readdirSync(dir)) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(s, /(secret_[A-Za-z0-9]{20,}|ntn_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/, f);
  }
});
