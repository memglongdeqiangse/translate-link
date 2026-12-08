import test from 'node:test';
import assert from 'node:assert/strict';
import { SingleFlightCache } from '../out/cache.js';
import { parseMarkdownSegments } from '../out/markdown/segments.js';
import {
  createDebouncer,
  createGenerationGuard,
  createMarkdownPreviewSession,
  planRetranslation,
} from '../out/markdown/follow.js';

/**
 * 编辑跟随调度(纯逻辑,计时函数注入)单测:
 * 断言防抖合并与过期丢弃的可见行为,不碰真实计时器与网络。
 */

/** 手动计时器:收下防抖器排入的定时器,由测试显式触发(模拟时间流逝)。 */
function createManualSchedule() {
  /** @type {{ fn: () => void, delayMs: number, cancelled: boolean } | null} */
  let pending = null;
  return {
    /** 与真实 setTimeout 同形:安排 fn,返回取消函数 */
    schedule: (fn, delayMs) => {
      const entry = { fn, delayMs, cancelled: false };
      pending = entry;
      return () => {
        entry.cancelled = true;
        if (pending === entry) {
          pending = null;
        }
      };
    },
    /** 触发当前挂起的定时器(到点) */
    fire: () => {
      const entry = pending;
      if (entry !== null && !entry.cancelled) {
        pending = null;
        entry.fn();
      }
    },
    /** 当前挂起的定时器(未触发) */
    getPending: () => pending,
  };
}

test('防抖合并:窗口内多次 trigger 只执行一次,执行的是最后一次的回调', () => {
  const manual = createManualSchedule();
  const debouncer = createDebouncer(500, manual.schedule);
  const calls = [];
  debouncer.trigger(() => calls.push('a'));
  debouncer.trigger(() => calls.push('b'));
  debouncer.trigger(() => calls.push('c'));
  assert.deepEqual(calls, [], '防抖窗口内不应执行任何回调');
  manual.fire();
  assert.deepEqual(calls, ['c'], '窗口结束只执行最后一次 trigger 的回调');
  manual.fire();
  assert.deepEqual(calls, ['c'], '定时器触发后不再重复执行');
});

test('防抖延迟:重翻回调以 500ms 延迟排程(编辑后约 500ms 预览刷新)', () => {
  const manual = createManualSchedule();
  const debouncer = createDebouncer(500, manual.schedule);
  debouncer.trigger(() => {});
  assert.equal(manual.getPending()?.delayMs, 500, '排程延迟应为 500ms');
});

test('防抖重置:窗口内新 trigger 会取消旧定时器,窗口重新计满才执行', () => {
  const manual = createManualSchedule();
  const debouncer = createDebouncer(500, manual.schedule);
  const calls = [];
  debouncer.trigger(() => calls.push('first'));
  const firstTimer = manual.getPending();
  debouncer.trigger(() => calls.push('second'));
  assert.notEqual(manual.getPending(), firstTimer, '新 trigger 应排入新定时器');
  assert.ok(firstTimer?.cancelled, '旧定时器应被取消');
  manual.fire();
  assert.deepEqual(calls, ['second'], '只有新定时器的回调会执行');
});

test('防抖取消:cancel 后到点也不执行(语言切换抢先重翻时丢弃悬置的编辑触发)', () => {
  const manual = createManualSchedule();
  const debouncer = createDebouncer(500, manual.schedule);
  const calls = [];
  debouncer.trigger(() => calls.push('should-not-run'));
  debouncer.cancel();
  assert.equal(manual.getPending(), null, 'cancel 应清掉挂起的定时器');
  manual.fire();
  assert.deepEqual(calls, [], '取消后到点不应执行');
});

test('防抖可复用:触发过一次后再次 trigger 正常工作', () => {
  const manual = createManualSchedule();
  const debouncer = createDebouncer(500, manual.schedule);
  const calls = [];
  debouncer.trigger(() => calls.push('one'));
  manual.fire();
  debouncer.trigger(() => calls.push('two'));
  manual.fire();
  assert.deepEqual(calls, ['one', 'two']);
});

test('代次守卫:next 递增代次,旧代次不再被视为当前(过期回调整体丢弃)', () => {
  const guard = createGenerationGuard();
  const gen1 = guard.next();
  assert.equal(guard.isCurrent(gen1), true, '刚取到的代次应是当前代次');
  const gen2 = guard.next();
  assert.equal(guard.isCurrent(gen1), false, '新代次出现后旧代次过期');
  assert.equal(guard.isCurrent(gen2), true, '新代次是当前代次');
});

// ==== 重翻计划:增量复用与语言联动 ====

/** 用旧文与其状态表构造「上一轮」(状态键为旧段索引)。 */
function roundOf(source, states) {
  const blocks = new Map(states.map(([i, state]) => [i, state]));
  return { segments: parseMarkdownSegments(source), blocks };
}

/** 段索引 → 送翻文本的速查表(断言 jobs 用)。 */
function jobTexts(plan) {
  return plan.jobs.map((j) => j.text);
}

test('重翻计划(无上一轮,首开):全部可翻译块标 pending 并产生任务,空白块不产生', () => {
  // 段索引:0=first, 1=空行, 2=纯列表标记行块(送翻文本全空白), 3=空行, 4=second
  const plan = planRetranslation(parseMarkdownSegments('first para\n\n- \n- \n\nsecond para'), null, true);
  assert.deepEqual(jobTexts(plan), ['first para', 'second para']);
  assert.deepEqual(plan.blocks.get(0), { state: 'pending' });
  assert.deepEqual(plan.blocks.get(4), { state: 'pending' });
  assert.equal(plan.blocks.has(2), false, '全空白可翻译块不标状态(不送翻,快照中无 loading 标记)');
});

test('重翻计划(编辑增量):未变块回填旧译文、不产生任务(零请求,无 loading 闪烁),变化块重翻', () => {
  // 段索引:0=first, 1=空行, 2=second, 3=空行, 4=third
  const previous = roundOf('first para\n\nsecond para\n\nthird para', [
    [0, { state: 'translated', translated: '[译]first para' }],
    [2, { state: 'translated', translated: '[译]second para' }],
    [4, { state: 'translated', translated: '[译]third para' }],
  ]);
  // 编辑:改 second 块,first/third 不变
  const plan = planRetranslation(
    parseMarkdownSegments('first para\n\nsecond para edited\n\nthird para'),
    previous,
    true,
  );
  assert.deepEqual(jobTexts(plan), ['second para edited'], '只有变化块产生送翻任务');
  assert.deepEqual(plan.blocks.get(0), { state: 'translated', translated: '[译]first para' });
  assert.deepEqual(plan.blocks.get(4), { state: 'translated', translated: '[译]third para' });
  assert.deepEqual(plan.blocks.get(2), { state: 'pending' }, '变化块标 pending 走正常翻译');
});

test('重翻计划(段索引漂移):插入新段后,未变块按送翻文本(而非索引)回填旧译文', () => {
  const previous = roundOf('first para\n\nsecond para\n\nthird para', [
    [0, { state: 'translated', translated: '[译]first para' }],
    [2, { state: 'translated', translated: '[译]second para' }],
    [4, { state: 'translated', translated: '[译]third para' }],
  ]);
  // 在 first 与 second 之间插入新段:新段索引 0=first, 2=inserted, 4=second, 6=third
  const plan = planRetranslation(
    parseMarkdownSegments('first para\n\ninserted para\n\nsecond para\n\nthird para'),
    previous,
    true,
  );
  assert.deepEqual(jobTexts(plan), ['inserted para'], '只有新增块送翻');
  assert.deepEqual(plan.blocks.get(0), { state: 'translated', translated: '[译]first para' });
  assert.deepEqual(
    plan.blocks.get(4),
    { state: 'translated', translated: '[译]second para' },
    '旧索引 2 的译文应回填到新索引 4(按文本匹配)',
  );
  assert.deepEqual(
    plan.blocks.get(6),
    { state: 'translated', translated: '[译]third para' },
    '旧索引 4 的译文应回填到新索引 6',
  );
  assert.deepEqual(plan.blocks.get(2), { state: 'pending' });
});

test('重翻计划(删除段):删掉一块后其余未变块仍回填', () => {
  const previous = roundOf('first para\n\nsecond para\n\nthird para', [
    [0, { state: 'translated', translated: '[译]first para' }],
    [2, { state: 'translated', translated: '[译]second para' }],
    [4, { state: 'translated', translated: '[译]third para' }],
  ]);
  // 删除 second 块(连同其后空行):新段索引 0=first, 2=third
  const plan = planRetranslation(parseMarkdownSegments('first para\n\nthird para'), previous, true);
  assert.deepEqual(jobTexts(plan), []);
  assert.deepEqual(plan.blocks.get(0), { state: 'translated', translated: '[译]first para' });
  assert.deepEqual(
    plan.blocks.get(2),
    { state: 'translated', translated: '[译]third para' },
    '旧索引 4 的译文应回填到新索引 2',
  );
});

test('重翻计划:未变块的旧状态为 failed 时保持 failed 不再送翻(补翻是重新执行命令的职责)', () => {
  const previous = roundOf('first para\n\nsecond para', [
    [0, { state: 'failed' }],
    [2, { state: 'translated', translated: '[译]second para' }],
  ]);
  const plan = planRetranslation(parseMarkdownSegments('first para\n\nsecond para'), previous, true);
  assert.deepEqual(jobTexts(plan), [], 'failed 未变块不重翻(编辑跟随只回填成功译文)');
  assert.deepEqual(plan.blocks.get(0), { state: 'failed' }, 'failed 标记保持');
});

test('重翻计划:未变块的旧状态为 pending(旧任务被作废)时重新送翻', () => {
  const previous = roundOf('first para\n\nsecond para', [
    [0, { state: 'pending' }],
    [2, { state: 'translated', translated: '[译]second para' }],
  ]);
  const plan = planRetranslation(parseMarkdownSegments('first para\n\nsecond para'), previous, true);
  assert.deepEqual(jobTexts(plan), ['first para'], 'pending 未变块重新产生任务');
  assert.deepEqual(plan.blocks.get(0), { state: 'pending' });
});

test('重翻计划(重复文本):文档里两块相同文本都能命中同一旧译文', () => {
  const previous = roundOf('same para', [[0, { state: 'translated', translated: '[译]same para' }]]);
  const plan = planRetranslation(parseMarkdownSegments('same para\n\nsame para'), previous, true);
  assert.deepEqual(jobTexts(plan), []);
  assert.deepEqual(plan.blocks.get(0), { state: 'translated', translated: '[译]same para' });
  assert.deepEqual(plan.blocks.get(2), { state: 'translated', translated: '[译]same para' });
});

test('重翻计划(语言联动):旧译文全部作废,已翻块也重进任务表并标 pending', () => {
  const previous = roundOf('first para\n\nsecond para', [
    [0, { state: 'translated', translated: '[译]first para' }],
    [2, { state: 'failed' }],
  ]);
  const plan = planRetranslation(parseMarkdownSegments('first para\n\nsecond para'), previous, false);
  // keepTranslated=false:translated 不回填(旧语言译文显示出来就错了),failed 也重试
  assert.deepEqual(jobTexts(plan), ['first para', 'second para']);
  assert.deepEqual(plan.blocks.get(0), { state: 'pending' });
  assert.deepEqual(plan.blocks.get(2), { state: 'pending' });
});

test('重翻计划:结构保护段不参与回填与送翻(任何模式下都原样保留)', () => {
  // 段索引:0=围栏代码块(整段), 1=空行, 2=text para
  const previous = roundOf('```js\ncode\n```\n\ntext para', [
    [2, { state: 'translated', translated: '[译]text para' }],
  ]);
  const plan = planRetranslation(parseMarkdownSegments('```js\ncode\n```\n\ntext para'), previous, true);
  assert.deepEqual(jobTexts(plan), []);
  assert.equal(plan.blocks.has(0), false, '代码块段不应有状态');
  assert.equal(plan.blocks.has(1), false, '空行段不应有状态');
  assert.deepEqual(plan.blocks.get(2), { state: 'translated', translated: '[译]text para' });
});

// ==== 预览会话(管线级):注入 fake 翻译函数,断言重翻调度的可见行为 ====

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 假翻译:译文 = 原文加前缀,记录全部调用(断言「零请求」)。 */
function makeFakeTranslate({ delayMs = 1 } = {}) {
  const calls = [];
  const translate = async (text) => {
    calls.push(text);
    await sleep(delayMs);
    return `[译]${text}`;
  };
  return { translate, calls };
}

/**
 * 组装会话:source.text 模拟源文档内容(编辑=改它),
 * schedule 用手动时钟(防抖不自动到点),stateSnapshots 记录每次状态通知时
 * 的块状态快照(断言「未变块从未回到 pending/loading」)。
 */
function makeSession({ source, translate, delayMs, schedule }) {
  const stateSnapshots = [];
  const readSourceCalls = [];
  const session = createMarkdownPreviewSession({
    readSource: async () => {
      readSourceCalls.push(source.text);
      return source.text;
    },
    translate,
    onStateChanged: () => {
      const round = session.currentRound();
      stateSnapshots.push(round === null ? null : new Map(round.blocks));
    },
    getConcurrency: () => 2,
    ...(schedule !== undefined ? { schedule } : {}),
    ...(delayMs !== undefined ? { debounceMs: delayMs } : {}),
  });
  return { session, stateSnapshots, readSourceCalls };
}

test('会话(防抖合并):窗口内多次编辑只触发一轮重翻,读源一次', async () => {
  const source = { text: 'first para\n\nsecond para' };
  const fake = makeFakeTranslate();
  const manual = createManualSchedule();
  const { session, readSourceCalls } = makeSession({ source, translate: fake.translate, schedule: manual.schedule });

  await session.ensureStarted();
  await sleep(30); // 首轮任务完成
  assert.equal(fake.calls.length, 2, '首开应翻译全部 2 块');
  assert.equal(readSourceCalls.length, 1);

  // 防抖窗口内连续三次编辑(同窗口,时钟未走)
  source.text = 'first para\n\nsecond para edited\n\nthird para';
  session.notifySourceEdited();
  source.text = 'first para\n\nsecond para edited again\n\nthird para';
  session.notifySourceEdited();
  source.text = 'first para\n\nsecond para final\n\nthird para';
  session.notifySourceEdited();
  assert.equal(fake.calls.length, 2, '防抖窗口内不应发起任何重翻');

  manual.fire(); // 500ms 窗口到
  await sleep(30);
  // 只有一轮重翻:读源一次,只翻变化块与新增块(first para 未变不重翻)
  assert.equal(readSourceCalls.length, 2, '三次编辑只应合并成一次读源重翻');
  assert.deepEqual(
    fake.calls.slice(2),
    ['second para final', 'third para'],
    '一轮重翻只翻变化块与新增块',
  );
  const round = session.currentRound();
  assert.deepEqual(round.blocks.get(0), { state: 'translated', translated: '[译]first para' });
  assert.deepEqual(round.blocks.get(2), { state: 'translated', translated: '[译]second para final' });
  assert.deepEqual(round.blocks.get(4), { state: 'translated', translated: '[译]third para' });
});

test('会话(增量复用):未变块直接回填旧译文,零请求且从未回到 pending(无 loading 闪烁)', async () => {
  const source = { text: 'first para\n\nsecond para' };
  const fake = makeFakeTranslate();
  const manual = createManualSchedule();
  const { session, stateSnapshots } = makeSession({ source, translate: fake.translate, schedule: manual.schedule });

  await session.ensureStarted();
  await sleep(30);
  stateSnapshots.length = 0; // 只观察重翻阶段

  // 编辑:改 second 块(段索引不变),first 不变
  source.text = 'first para\n\nsecond para edited';
  session.notifySourceEdited();
  manual.fire();
  await sleep(30);

  assert.deepEqual(fake.calls, ['first para', 'second para', 'second para edited'], '未变块零请求');
  // 重翻过程中每个状态通知里,first 块(索引 0)都保持已译,从未回到 pending
  for (const snapshot of stateSnapshots) {
    if (snapshot !== null) {
      assert.deepEqual(
        snapshot.get(0),
        { state: 'translated', translated: '[译]first para' },
        '未变块在重翻全程不应回到 pending(无 loading 闪烁)',
      );
    }
  }
  assert.ok(stateSnapshots.length > 0, '重翻应有状态通知(快照刷新)');
});

test('会话(语言联动):invalidateTranslations 使已翻块全部重翻(新语言),切回旧语言命中单飞缓存', async () => {
  // 组合真实 SingleFlightCache(与 extension.ts 的 translateCached 同机制:key 含 from/to)
  const source = { text: 'first para\n\nsecond para' };
  const loads = [];
  const cache = new SingleFlightCache(64);
  let lang = 'en';
  const translateCached = async (text) => {
    const translated = await cache.getOrLoad(`${lang}|${text}`, async () => {
      loads.push(`${lang}|${text}`);
      await sleep(1);
      return `[${lang}译]${text}`;
    });
    return translated;
  };
  const manual = createManualSchedule();
  const { session } = makeSession({ source, translate: translateCached, schedule: manual.schedule });

  await session.ensureStarted();
  await sleep(30);
  assert.equal(loads.length, 2, '首开:2 块真实请求(en)');

  // 切换目标语言:已打开的预览整体重翻成新语言
  lang = 'zh-CN';
  session.invalidateTranslations();
  await sleep(30);
  assert.equal(loads.length, 4, '语言切换后全部块重新请求(zh-CN)');
  assert.ok(loads.slice(2).every((k) => k.startsWith('zh-CN|')), '重发请求的语言键应为新语言');
  let round = session.currentRound();
  assert.deepEqual(round.blocks.get(0), { state: 'translated', translated: '[zh-CN译]first para' });

  // 切回原目标语言:未变块命中缓存,零真实请求
  lang = 'en';
  session.invalidateTranslations();
  await sleep(30);
  assert.equal(loads.length, 4, '切回 en 后全部命中缓存,无新请求');
  round = session.currentRound();
  assert.deepEqual(round.blocks.get(0), { state: 'translated', translated: '[en译]first para' });
});

test('会话(过期丢弃):翻译进行中编辑源文档,旧任务的迟到回调整体丢弃(防段索引漂移与幽灵刷新)', async () => {
  // 受控翻译:请求挂起,由测试逐个 resolve
  const requests = new Map(); // text -> { resolve }
  const translate = (text) =>
    new Promise((resolve) => {
      requests.set(text, { resolve });
    });
  const source = { text: 'first para\n\nsecond para' };
  const manual = createManualSchedule();
  const { session } = makeSession({ source, translate, schedule: manual.schedule });

  await session.ensureStarted();
  // 首轮两块在飞(未 resolve,状态 pending)

  // 编辑:删除 second 块,新增 edited 块——旧任务(second para 请求)仍在飞
  source.text = 'first para\n\nedited para';
  session.notifySourceEdited();
  manual.fire(); // 防抖到点,开新一轮(旧代次作废)
  await sleep(10); // 等新一轮任务发起:first(未变 pending 重发)+ edited
  assert.ok(requests.has('first para'), '新一轮应重发未变的 pending 块');
  assert.ok(requests.has('edited para'), '新一轮应翻新增块');

  // 旧任务(second para,旧代次)迟到完成:回调应被丢弃。
  // 新段序列:0=first, 2=edited;旧回调若未被丢弃,会按旧索引 2 写入——
  // 恰好撞上 edited 块(段索引漂移污染,污染后这里是 [旧译]second para)
  requests.get('second para')?.resolve('[旧译]second para');
  await sleep(10);
  let round = session.currentRound();
  assert.deepEqual(
    round.blocks.get(2),
    { state: 'pending' },
    'edited 块应保持 pending(新任务未完成),旧代次迟到译文不得写入',
  );

  // 新任务正常完成:写入正确
  requests.get('edited para')?.resolve('[译]edited para');
  requests.get('first para')?.resolve('[译]first para');
  await sleep(10);
  round = session.currentRound();
  assert.deepEqual(round.blocks.get(2), { state: 'translated', translated: '[译]edited para' });
  assert.deepEqual(round.blocks.get(0), { state: 'translated', translated: '[译]first para' });
});

test('会话(ensureStarted 幂等):重复调用不重复开轮、不重复发请求', async () => {
  const source = { text: 'first para' };
  const fake = makeFakeTranslate();
  const { session } = makeSession({ source, translate: fake.translate });

  await session.ensureStarted();
  await session.ensureStarted(); // 渐进刷新引起的重入
  await sleep(30);
  assert.deepEqual(fake.calls, ['first para'], '重复 ensureStarted 不应重复发起翻译');
});

// ==== 会话生命周期(#8):关 tab 停任务、聚焦补翻失败块 ====

test('会话(stop 停任务):停止后不再发起新块请求,在途回调丢弃且状态清空', async () => {
  const source = { text: 'one para\n\ntwo para\n\nthree para\n\nfour para' };
  const calls = [];
  const translate = async (text) => {
    calls.push(text);
    await sleep(30); // 慢翻译:制造「在途」窗口与排队块
    return `[译]${text}`;
  };
  const { session, stateSnapshots } = makeSession({ source, translate });
  await session.ensureStarted();
  await sleep(10); // concurrency 2:前两块在途,其余排队
  session.stop(); // 预览标签关闭:停止任务
  await sleep(80); // 在途请求自然结束(LLM 超时同理)
  assert.equal(calls.length, 2, '只有已在途的两块发起过,排队块停发');
  assert.equal(session.currentRound(), null, '停止后状态清空(下次打开/恢复重走全流程)');
  const notifiedAfterSettle = stateSnapshots.length;
  await sleep(50);
  assert.equal(stateSnapshots.length, notifiedAfterSettle, '在途回调到达即丢弃,不再有状态通知');
  assert.equal(calls.length, 2, '停止后也不因迟到结果触发新请求');
});

test('会话(补翻):retryFailed 只重发失败块,成功后回填译文,成功块不动', async () => {
  const source = { text: 'first para\n\nsecond para' };
  const calls = [];
  let failSecond = true;
  const translate = async (text) => {
    calls.push(text);
    await sleep(1);
    if (text === 'second para' && failSecond) {
      throw new Error('模拟失败(重试仍失败)');
    }
    return `[译]${text}`;
  };
  const { session } = makeSession({ source, translate });
  await session.ensureStarted();
  await sleep(30);
  // 首轮:first 成功;second 失败 + 重试仍失败 → failed 终态
  let round = session.currentRound();
  assert.deepEqual(round.blocks.get(0), { state: 'translated', translated: '[译]first para' });
  assert.equal(round.blocks.get(2).state, 'failed');
  assert.equal(round.blocks.get(2).text, 'second para', '失败状态保留送翻文本供补翻');

  // 聚焦补翻:second 恢复成功
  failSecond = false;
  await session.retryFailed();
  await sleep(30);
  round = session.currentRound();
  assert.deepEqual(
    round.blocks.get(2),
    { state: 'translated', translated: '[译]second para' },
    '补翻成功后回填译文',
  );
  // 首轮 first×1 + second 失败×1 + 重试×1,补翻 second×1
  assert.deepEqual(
    calls,
    ['first para', 'second para', 'second para', 'second para'],
    '补翻只重发失败块,成功块不动',
  );
});

test('会话(补翻幂等):无失败块时 retryFailed 不发任何请求、不通知刷新', async () => {
  const source = { text: 'first para\n\nsecond para' };
  const fake = makeFakeTranslate();
  const { session, stateSnapshots } = makeSession({ source, translate: fake.translate });
  await session.ensureStarted();
  await sleep(30);
  stateSnapshots.length = 0;
  await session.retryFailed();
  await sleep(30);
  assert.deepEqual(fake.calls, ['first para', 'second para'], '无失败块时补翻不发请求');
  assert.equal(stateSnapshots.length, 0, '无失败块时纯聚焦,无状态变化');
});
