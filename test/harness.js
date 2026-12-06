'use strict';
// Apps Script のグローバル（PropertiesService / UrlFetchApp など）をモックし、
// src/*.gs を1つの vm コンテキストに読み込む。Notion と GitHub はメモリ上の偽サーバー。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const SRC = path.join(__dirname, '..', 'src');
const DS_ID = 'a9b295ea-263b-4333-bb2d-2f70410d2e2a';
const NOTION_TOKEN = 'test-notion-token';
const GITHUB_TOKEN = 'test-github-token';
const SECRET = 'test-webhook-secret-0123456789abcdef0123456789';

class MemoryProps {
  constructor(init) { this.data = Object.assign({}, init || {}); }
  getProperty(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; }
  setProperty(k, v) { this.data[k] = String(v); return this; }
  deleteProperty(k) { delete this.data[k]; return this; }
  getProperties() { return Object.assign({}, this.data); }
}

function response(status, body, headers) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    getResponseCode: () => status,
    getContentText: () => text,
    getHeaders: () => headers || {},
  };
}

/** Notion 偽サーバー */
class FakeNotion {
  constructor(opts) {
    opts = opts || {};
    this.gymName = opts.gymName || '🏋 Gym';
    this.githubName = opts.githubName || 'GitHub Contributions';
    this.dateName = 'Date';
    this.pageSize = opts.pageSize || 100;
    this.pages = [];
    this.calls = [];
    this.failures = []; // {match: fn(method, path), status, times, headers}
    this.schemaOverride = null;
    this.seq = 0;
  }
  addPage(date, values) {
    values = values || {};
    const id = 'page-' + (++this.seq);
    this.pages.push({ id, date, gym: values.gym === undefined ? null : values.gym, github: values.github === undefined ? null : values.github, trashed: false });
    return id;
  }
  page(date) { return this.pages.filter((p) => p.date === date); }
  gymOf(date) { const p = this.page(date); return p.length === 1 ? p[0].gym : undefined; }
  githubOf(date) { const p = this.page(date); return p.length === 1 ? p[0].github : undefined; }
  failWhen(match, status, times, headers) { this.failures.push({ match, status, times: times || 1, headers }); }
  patches() { return this.calls.filter((c) => c.method === 'patch'); }
  toApi(p) {
    const props = {};
    props[this.dateName] = { id: 'd', type: 'date', date: p.date ? { start: p.date, end: null, time_zone: null } : null };
    props[this.gymName] = { id: 'g', type: 'number', number: p.gym };
    props[this.githubName] = { id: 'h', type: 'number', number: p.github };
    return { object: 'page', id: p.id, archived: false, in_trash: false, properties: props };
  }
  handle(method, url, params) {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/v1/, '');
    const body = params.payload ? JSON.parse(params.payload) : undefined;
    this.calls.push({ method, path: p, body });
    if (params.headers.Authorization !== 'Bearer ' + NOTION_TOKEN) return response(401, { code: 'unauthorized', message: 'bad token' });
    if (params.headers['Notion-Version'] !== '2025-09-03') return response(400, { code: 'bad_version' });
    for (const f of this.failures) {
      if (f.times > 0 && f.match(method, p, body)) { f.times--; return response(f.status, { code: 'fail', message: 'injected' }, f.headers); }
    }
    let m;
    if (method === 'get' && (m = p.match(/^\/data_sources\/([^/]+)$/))) {
      if (m[1] !== DS_ID) return response(404, { code: 'object_not_found' });
      if (this.schemaOverride) return response(200, { object: 'data_source', properties: this.schemaOverride });
      const props = {};
      props[this.dateName] = { id: 'd', name: this.dateName, type: 'date' };
      props[this.gymName] = { id: 'g', name: this.gymName, type: 'number' };
      props[this.githubName] = { id: 'h', name: this.githubName, type: 'number' };
      props['Name'] = { id: 'title', name: 'Name', type: 'title' };
      return response(200, { object: 'data_source', id: DS_ID, properties: props });
    }
    if (method === 'post' && (m = p.match(/^\/data_sources\/([^/]+)\/query$/))) {
      if (m[1] !== DS_ID) return response(404, { code: 'object_not_found' });
      let lo = '0000-00-00', hi = '9999-99-99';
      for (const c of body.filter.and) {
        if (c.property !== this.dateName) return response(400, { code: 'validation_error' });
        if (c.date.on_or_after) lo = c.date.on_or_after;
        if (c.date.on_or_before) hi = c.date.on_or_before;
      }
      const all = this.pages.filter((x) => !x.trashed && x.date && x.date.slice(0, 10) >= lo && x.date.slice(0, 10) <= hi);
      const start = body.start_cursor ? Number(body.start_cursor) : 0;
      const slice = all.slice(start, start + this.pageSize);
      const more = start + this.pageSize < all.length;
      return response(200, { object: 'list', results: slice.map((x) => this.toApi(x)), has_more: more, next_cursor: more ? String(start + this.pageSize) : null });
    }
    if (method === 'patch' && (m = p.match(/^\/pages\/([^/]+)$/))) {
      const pg = this.pages.find((x) => x.id === m[1]);
      if (!pg) return response(404, { code: 'object_not_found' });
      for (const k of Object.keys(body.properties)) {
        if (k === this.gymName) pg.gym = body.properties[k].number;
        else if (k === this.githubName) pg.github = body.properties[k].number;
        else return response(400, { code: 'validation_error', message: 'unknown property ' + k });
      }
      return response(200, this.toApi(pg));
    }
    return response(404, { code: 'invalid_request_url' });
  }
}

/** GitHub GraphQL 偽サーバー */
class FakeGitHub {
  constructor() {
    this.days = {};
    this.mode = 'ok'; // ok | http500 | graphqlError | nullUser | throw | badCount
    this.calls = [];
  }
  handle(method, url, params) {
    const body = JSON.parse(params.payload);
    this.calls.push(body);
    if (params.headers.Authorization !== 'bearer ' + GITHUB_TOKEN) return response(401, { message: 'Bad credentials' });
    if (this.mode === 'throw') throw new Error('Address unavailable');
    if (this.mode === 'http500') return response(502, 'Bad Gateway');
    if (this.mode === 'graphqlError') return response(200, { data: null, errors: [{ message: 'Something went wrong' }] });
    if (this.mode === 'nullUser') return response(200, { data: { viewer: { login: 'beyosuke' }, user: null } });
    const days = Object.keys(this.days).sort().map((d) => ({ date: d, contributionCount: this.mode === 'badCount' ? -1 : this.days[d] }));
    const weeks = [];
    for (let i = 0; i < days.length; i += 7) weeks.push({ contributionDays: days.slice(i, i + 7) });
    return response(200, {
      data: {
        viewer: { login: 'beyosuke' },
        user: {
          login: body.variables.login,
          contributionsCollection: {
            hasAnyRestrictedContributions: true,
            restrictedContributionsCount: 3,
            contributionCalendar: { totalContributions: 0, weeks },
          },
        },
      },
    });
  }
}

function createEnv(opts) {
  opts = opts || {};
  const scriptProps = new MemoryProps(Object.assign({
    NOTION_TOKEN,
    GITHUB_TOKEN,
    WEBHOOK_SECRET: SECRET,
    GYM_START_DATE: '2026-11-01',
  }, opts.scriptProps || {}));
  const userProps = new MemoryProps();
  const notion = new FakeNotion(opts.notion);
  const github = new FakeGitHub();
  const logs = [];
  const sleeps = [];
  const triggers = [];
  const lock = { available: true, held: false };

  const sandbox = {
    console: {
      log: (m) => logs.push(['log', m]),
      warn: (m) => logs.push(['warn', m]),
      error: (m) => logs.push(['error', m]),
    },
    PropertiesService: {
      getScriptProperties: () => scriptProps,
      getUserProperties: () => userProps,
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => { if (!lock.available || lock.held) return false; lock.held = true; return true; },
        releaseLock: () => { lock.held = false; },
      }),
    },
    UrlFetchApp: {
      fetch: (url, params) => {
        const method = (params.method || 'get').toLowerCase();
        if (url.startsWith('https://api.notion.com/')) return notion.handle(method, url, params);
        if (url === 'https://api.github.com/graphql') return github.handle(method, url, params);
        throw new Error('unexpected url ' + url);
      },
    },
    Utilities: {
      sleep: (ms) => sleeps.push(ms),
      getUuid: () => crypto.randomUUID(),
    },
    ContentService: {
      MimeType: { JSON: 'JSON' },
      createTextOutput: (text) => ({ text, mime: null, setMimeType(m) { this.mime = m; return this; }, getContent() { return this.text; } }),
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => { triggers.splice(triggers.indexOf(t), 1); },
      newTrigger: (fn) => {
        const spec = { fn };
        const b = {
          timeBased: () => b, everyDays: (n) => { spec.everyDays = n; return b; },
          atHour: (h) => { spec.hour = h; return b; }, inTimezone: (tz) => { spec.tz = tz; return b; },
          create: () => { const t = { spec, getHandlerFunction: () => fn }; triggers.push(t); return t; },
        };
        return b;
      },
    },
  };
  const ctx = vm.createContext(sandbox);
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith('.gs')).sort()) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f });
  }
  return { ctx, notion, github, scriptProps, userProps, logs, sleeps, triggers, lock };
}

/** vm 内のオブジェクトを通常のオブジェクトに（deepStrictEqual のため） */
function plain(x) { return x === undefined ? x : JSON.parse(JSON.stringify(x)); }

/** 日本時間の日時文字列から Date を作る */
function jst(s) { return new Date(s + '+09:00'); }

function webhookBody(over) {
  return JSON.stringify(Object.assign({ secret: SECRET, event: 'gym_checkin' }, over || {}));
}

module.exports = { createEnv, plain, jst, webhookBody, SECRET, MemoryProps };
