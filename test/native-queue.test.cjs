const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../extension/content.js'), 'utf8');
const rowSelector = '.queue__itemWrapper:not(.queue__fallback)';
const activeSelector = '.queueItemView.m-active';

function loadContent(runtime) {
  vm.runInContext(source.replace(/^  mount\(\);[\s\S]*$/m,
    '  globalThis.testQueue = { playlist, likes, collect, firstCandidates, clearNativeQueue, readNativeQueue, buildNativeQueue, showSkipped };\n})();'), runtime);
  return runtime.testQueue;
}

function fixture(paths, activeIndex, {
  clearAfter = Infinity, keepHistory = false, ignoreFirstClear = false,
  variableHeight = false, footerHeight = 0, staleQueueHeight = 0, badgePath,
  needsScrollToResize = false, initiallyPaused = false, advanceOnAppend = false,
  pauseOnAppend = false, shouldAppend = () => true
} = {}) {
  const rowHeight = index => variableHeight && index % 5 === 0 ? 72 : 56;
  const rowTop = index => Array.from({ length: index }, (_, offset) => rowHeight(offset))
    .reduce((sum, height) => sum + height, 0) + (variableHeight && index > 20 ? 37 : 0);
  let visible = false;
  let elapsed = 0;
  let clearedAt = Infinity;
  let clearClicks = 0;
  let clearCommitted = false;
  let paused = initiallyPaused;
  const appendPlayback = [];
  let scrollTop = rowTop(activeIndex);
  let paintedScrollTop = scrollTop;
  let resizeAt = Infinity;
  const scroller = {
    get clientHeight() {
      if (needsScrollToResize && elapsed < resizeAt) return 136;
      return clearCommitted && staleQueueHeight ? 136 : 448;
    },
    get scrollHeight() {
      return Math.max(this.clientHeight, rowTop(paths.length) + footerHeight, clearCommitted ? staleQueueHeight : 0);
    },
    get scrollTop() { return Math.min(scrollTop, this.scrollHeight - this.clientHeight); },
    set scrollTop(value) {
      scrollTop = value;
      if (needsScrollToResize && value > 0 && paths.length > 20 && resizeAt === Infinity) {
        resizeAt = elapsed + 120;
      }
    },
    querySelector(selector) {
      return selector === '.queue__itemsHeight' ? holder : holder.querySelector(selector);
    },
    querySelectorAll: selector => holder.querySelectorAll(selector)
  };
  const holder = {
    getBoundingClientRect() {
      const top = 100 - scroller.scrollTop;
      const height = rowTop(paths.length) + footerHeight;
      return { top, bottom: top + height, height };
    },
    querySelectorAll(selector) {
      assert.equal(selector, rowSelector);
      return paths.flatMap((pathname, index) => {
        const offset = rowTop(index);
        const height = rowHeight(index);
        if (offset + height <= paintedScrollTop || offset >= paintedScrollTop + scroller.clientHeight) return [];
        const row = {
          offsetHeight: height,
          getBoundingClientRect() {
            const top = 100 + offset - scroller.scrollTop;
            return { top, bottom: top + height, height };
          },
          querySelector: () => ({ pathname })
        };
        row.active = index === activeIndex;
        row.closest = () => row;
        return [row];
      }).reverse();
    },
    querySelector(selector) {
      if (selector === '.queue__fallback' && footerHeight) {
        const bounds = this.getBoundingClientRect();
        const bottom = clearCommitted && staleQueueHeight ? bounds.top + staleQueueHeight : bounds.bottom;
        return { getBoundingClientRect: () => ({ top: bottom - footerHeight, bottom, height: footerHeight }) };
      }
      return selector === activeSelector ? this.querySelectorAll(rowSelector).find(row => row.active) : null;
    }
  };
  const document = {
    querySelector(selector) {
      switch (selector) {
        case '.queue.m-visible': return visible;
        case '.queue.m-visible .queue__scrollableInner': return visible && scroller;
        case '.playbackSoundBadge__showQueue': return { click() { visible = true; } };
        case '.queue.m-visible .queue__hide': return { click() { visible = false; } };
        case '.queue.m-visible .queue__clear':
          return {
            click() {
              clearClicks++;
              if (!ignoreFirstClear || clearClicks > 1) clearedAt = elapsed + clearAfter;
            }
          };
        case '.playControls__play.playing': return { click() { paused = true; } };
        case '.playControls__play': return { click() { paused = false; }, classList: { contains: () => !paused } };
        case '.playbackSoundBadge__titleLink': return { pathname: badgePath ?? paths[activeIndex] };
      }
    }
  };
  const runtime = vm.createContext({
    scShuffleQueue: {}, document,
    Date: { now: () => elapsed },
    setTimeout(callback, ms) {
      elapsed += ms;
      if (elapsed >= clearedAt) {
        if (keepHistory) {
          paths = paths.slice(0, activeIndex + 1);
        } else {
          paths = [paths[activeIndex]];
          activeIndex = 0;
        }
        clearedAt = Infinity;
        clearCommitted = true;
        if (staleQueueHeight) scrollTop = staleQueueHeight - scroller.clientHeight;
      }
      paintedScrollTop = scroller.scrollTop;
      callback();
    }
  });
  const playlistTrack = pathname => ({
    path: pathname,
    row: {
      querySelector(selector) {
        if (selector === '.playButton') {
          return { click() { paths.push(pathname); activeIndex = paths.length - 1; paused = false; } };
        }
        if (selector === '.addToNextUp') {
          return {
            click() {
              appendPlayback.push(!paused);
              if (!shouldAppend(pathname, clearClicks)) return;
              paths.push(pathname);
              if (advanceOnAppend && appendPlayback.length === 1) activeIndex = paths.length - 1;
              if (pauseOnAppend) paused = true;
            }
          };
        }
      }
    }
  });
  return {
    ...loadContent(runtime), playlistTrack, isPaused: () => paused,
    elapsed: () => elapsed, clearClicks: () => clearClicks, appendPlayback
  };
}

test('collects 359 unnumbered playlist rows and still rejects a missing row', async () => {
  const rows = Array.from({ length: 359 }, (_, index) => ({
    querySelector(selector) {
      if (selector === '.trackItem__trackTitle') {
        return { pathname: `/artist/track-${index + 1}`, textContent: `Track ${index + 1}` };
      }
      return selector === '.trackItem.m-playable .playButton' ? {} : null;
    },
    scrollIntoView() {}
  }));
  const list = { querySelectorAll: () => rows, closest: () => list, querySelector: () => null };
  let elapsed = 0;
  const runtime = vm.createContext({
    scShuffleQueue: {},
    document: { querySelector: () => ({ textContent: '359' }) },
    window: {},
    Date: { now: () => elapsed },
    setTimeout(callback, ms) { elapsed += ms; callback(); }
  });
  const { collect } = loadContent(runtime);
  const controls = { status: {}, progress: {} };
  const tracks = await collect(list, controls, () => {});
  assert.equal(tracks.length, 359);
  assert.equal(tracks.at(-1).path, '/artist/track-359');
  rows.pop();
  await assert.rejects(collect(list, controls, () => {}), /359.*358/);
});

test('waits for 79 cold-start placeholders before building the first queue', async () => {
  let elapsed = 0;
  const rows = Array.from({ length: 359 }, (_, index) => ({
    querySelector(selector) {
      const loaded = index < 280 || elapsed >= 600 + (index - 280) * 38;
      if (!loaded) return null;
      if (selector === '.trackItem__trackTitle') {
        return { pathname: `/artist/track-${index + 1}`, textContent: `Track ${index + 1}` };
      }
      if (selector === '.trackItem.m-playable .playButton') return index === 11 ? null : {};
      if (selector.startsWith('.trackItem.m-disabled')) return index === 11 ? {} : null;
      return null;
    }
  }));
  const list = { querySelectorAll: () => rows };
  const runtime = vm.createContext({
    scShuffleQueue: {},
    document: { querySelector: () => ({ textContent: '359' }) },
    window: {},
    Date: { now: () => elapsed },
    setTimeout(callback, ms) { elapsed += ms; callback(); }
  });
  const { collect } = loadContent(runtime);
  const tracks = await collect(list, { status: {}, progress: {} }, () => {});

  assert.equal(tracks.filter(track => track.playable).length, 358);
  assert.equal(tracks.filter(track => track.pending).length, 0);
  assert.equal(tracks[11].playable, false);
  assert.equal(tracks.at(-1).title, 'Track 359');
  assert.ok(elapsed >= 600 + 78 * 38 && elapsed < 4000);
});

test('a placeholder which never gets data stays pending after the bounded wait', async () => {
  let elapsed = 0;
  const list = { querySelectorAll: () => [{ querySelector: () => null }] };
  const runtime = vm.createContext({
    scShuffleQueue: {},
    document: { querySelector: () => ({ textContent: '1' }) },
    window: {},
    Date: { now: () => elapsed },
    setTimeout(callback, ms) { elapsed += ms; callback(); }
  });
  const { collect } = loadContent(runtime);
  const [track] = await collect(list, { status: {}, progress: {} }, () => {});
  assert.equal(track.playable, false);
  assert.equal(track.pending, true);
  assert.equal(elapsed, 12_000);
});

test('revisits four stalled Likes cards, including one initially in view', async () => {
  let elapsed = 0;
  let visible = 2;
  const missing = new Set([2, 4, 6, 8]);
  const visited = [];
  const rows = Array.from({ length: 10 }, (_, index) => ({
    querySelector(selector) {
      if (missing.has(index)) return null;
      if (selector.includes('a.playableTile__mainHeading')) {
        return { pathname: `/artist/like-${index + 1}`, textContent: `Like ${index + 1}` };
      }
      return selector === '.playButton' ? {} : null;
    },
    getBoundingClientRect() {
      return visible === index ? { top: 100, bottom: 150 } : { top: 1200, bottom: 1250 };
    },
    scrollIntoView() {
      visible = index;
      if (missing.delete(index)) visited.push(index);
    }
  }));
  const list = { parentElement: { querySelector: () => null }, querySelectorAll: () => rows };
  const runtime = vm.createContext({
    scShuffleQueue: {}, window: { innerHeight: 800 },
    Date: { now: () => elapsed },
    setTimeout(callback, ms) { elapsed += ms; callback(); }
  });
  const { likes, collect } = loadContent(runtime);
  const tracks = await collect(list, { status: {}, progress: {} }, () => {}, likes);
  assert.deepEqual(visited, [2, 4, 6, 8]);
  assert.ok(tracks.every(track => track.playable));
  assert.ok(elapsed < 3000);
});

test('excludes the four trailing Likes fillers without treating an entire blank row as padding', async () => {
  let elapsed = 0;
  const rows = Array.from({ length: 18 }, (_, index) => ({
    offsetTop: Math.floor(index / 6) * 180,
    firstElementChild: { classList: { contains: cls => index >= 14 && cls === 'audibleTilePlaceholder' } },
    querySelector(selector) {
      if (index >= 14) return null;
      if (selector.includes('a.playableTile__mainHeading')) {
        return { pathname: `/artist/like-${index + 1}`, textContent: `Like ${index + 1}` };
      }
      return selector === '.playButton' ? {} : null;
    }
  }));
  const list = {
    parentElement: { matches: selector => selector === '.badgeList', querySelector: () => null },
    querySelectorAll: () => rows
  };
  const runtime = vm.createContext({
    scShuffleQueue: {}, window: {},
    Date: { now: () => elapsed },
    setTimeout(callback, ms) { elapsed += ms; callback(); }
  });
  const { likes, collect } = loadContent(runtime);
  const tracks = await collect(list, { status: {}, progress: {} }, () => {}, likes);
  assert.equal(tracks.length, 14);
  assert.ok(tracks.every(track => track.playable));
  assert.ok(elapsed < 5000);

  rows[12].querySelector = () => null;
  rows[13].querySelector = () => null;
  rows[12].firstElementChild = rows[14].firstElementChild;
  rows[13].firstElementChild = rows[14].firstElementChild;
  const fullBlankRow = await collect(list, { status: {}, progress: {} }, () => {}, likes);
  assert.equal(fullBlankRow.length, 18);
  assert.equal(fullBlankRow.filter(track => track.pending).length, 6);
});

test('collects all Likes pages by waiting for the loader to disappear', async () => {
  let elapsed = 0;
  let nextPageAt = Infinity;
  let pages = 1;
  const allRows = Array.from({ length: 60 }, (_, index) => ({
    querySelector(selector) {
      if (selector.includes('a.playableTile__mainHeading')) {
        return { pathname: `/artist/like-${index + 1}`, textContent: `Like ${index + 1}` };
      }
      if (selector === '.playButton') return {};
      return null;
    }
  }));
  const loader = { scrollIntoView() { nextPageAt = elapsed + 180; } };
  const list = {
    parentElement: { querySelector: selector => selector === '.loading' && pages < 3 ? loader : null },
    querySelectorAll: selector => selector.includes('.badgeList__item') && selector.includes('.soundList__item') ?
      allRows.slice(0, pages * 24) : []
  };
  const runtime = vm.createContext({
    scShuffleQueue: {},
    document: { querySelector() { assert.fail('Likes should not need a playlist counter'); } },
    window: {},
    Date: { now: () => elapsed },
    setTimeout(callback, ms) {
      elapsed += ms;
      if (elapsed >= nextPageAt) {
        pages++;
        nextPageAt = Infinity;
      }
      callback();
    }
  });
  const { likes, collect } = loadContent(runtime);
  const seenWhileLoading = [];
  const tracks = await collect(list, { status: {}, progress: {} }, () => {}, likes,
    loaded => seenWhileLoading.push([elapsed, loaded.length]));
  assert.equal(tracks.length, 60);
  assert.ok(tracks.every(track => track.playable));
  assert.equal(tracks[0].path, '/artist/like-1');
  assert.equal(tracks.at(-1).path, '/artist/like-60');
  assert.deepEqual(seenWhileLoading, [[0, 24], [180, 48], [360, 60]]);
});

test('early selection respects the newest-20 mode on both source layouts', () => {
  const queueSource = readFileSync(path.join(__dirname, '../extension/queue.js'), 'utf8');
  const runtime = vm.createContext({});
  vm.runInContext(queueSource, runtime);
  const { firstCandidates, playlist, likes } = loadContent(runtime);
  const tracks = Array.from({ length: 40 }, (_, index) => ({ position: index + 1, playable: true }));
  assert.equal(firstCandidates(tracks.slice(0, 20), true, playlist, 40).length, 0);
  assert.deepEqual(Array.from(firstCandidates(tracks.slice(0, 23), true, playlist, 40), t => t.position).sort(),
    [21, 22, 23]);
  assert.ok(firstCandidates(tracks, true, likes, null).every(track => track.position <= 20));
  assert.equal(firstCandidates(tracks.slice(0, 10), false, likes, null).length, 10);
});

test('does not silently shuffle a partial Likes collection if pagination stalls', async () => {
  let elapsed = 0;
  const loader = { scrollIntoView() {} };
  const list = {
    parentElement: { querySelector: () => loader },
    querySelectorAll: () => [{ querySelector: () => null }]
  };
  const runtime = vm.createContext({
    scShuffleQueue: {}, window: {},
    Date: { now: () => elapsed },
    setTimeout(callback, ms) { elapsed += ms; callback(); }
  });
  const { likes, collect } = loadContent(runtime);
  await assert.rejects(collect(list, { status: {}, progress: {} }, () => {}, likes), /остановил загрузку лайков/);
});

test('waits for delayed Clear before building the new queue', async () => {
  const player = fixture(['/artist/history', '/artist/first', '/artist/old-next'], 1, { clearAfter: 450 });
  await player.clearNativeQueue({ path: '/artist/first' }, () => {});
  assert.ok(player.elapsed() >= 450);
  assert.equal(player.isPaused(), false);
});

test('a second shuffle can clear upcoming tracks while keeping a long playback history', async () => {
  const history = Array.from({ length: 60 }, (_, index) => `/artist/played-${index}`);
  const player = fixture([...history, '/artist/first', '/artist/old-next'], history.length, {
    clearAfter: 450,
    keepHistory: true,
    ignoreFirstClear: true
  });
  await player.clearNativeQueue({ path: '/artist/first' }, () => {});
  assert.equal(player.clearClicks(), 2);
  assert.equal(player.isPaused(), false);
});

test('clear still fails when a previous upcoming track stays in the queue', async () => {
  const player = fixture(['/artist/history', '/artist/first', '/artist/old-next'], 1);
  await assert.rejects(player.clearNativeQueue({ path: '/artist/first' }, () => {}), /оставил старые треки/);
  assert.equal(player.clearClicks(), 2);
});

test('accepts a cleared queue when the active row and playback badge use different links', async () => {
  const first = { path: '/artist/current' };
  const player = fixture(['/other-name/same-track', '/artist/old-next'], 0, {
    badgePath: first.path, clearAfter: 80, footerHeight: 80
  });
  await player.clearNativeQueue(first, () => {});
  const actual = await player.readNativeQueue([first], { status: {}, progress: {} }, () => {});
  assert.deepEqual(Array.from(actual), [first.path]);
});

test('clears a queue whose footer and scrollbar still use the old 8461px scroll range', async () => {
  const first = { path: '/artist/current' };
  const player = fixture([first.path, '/artist/old-next'], 0, {
    clearAfter: 80, footerHeight: 80, staleQueueHeight: 8461
  });
  assert.equal(await player.clearNativeQueue(first, () => {}), 0);
  assert.equal(player.clearClicks(), 1);
});

test('reads 500 tracks in screen order through a virtual queue with history and uneven layout', async () => {
  const tracks = Array.from({ length: 500 }, (_, index) => ({ path: `/artist/track-${index}` }));
  const paths = tracks.map(({ path }) => path);
  paths[0] += '/s-shared/';
  const player = fixture(['/artist/history', ...paths], 1, { variableHeight: true, footerHeight: 80 });
  const actual = await player.readNativeQueue(tracks, { status: {}, progress: {} }, () => {});
  assert.deepEqual(Array.from(actual), tracks.map(track => track.path));
});

test('retries the same queue when SoundCloud drops several positions on the first attempt', async () => {
  const dropped = new Set([21, 39, 58].map(number => `/artist/track-${number}`));
  const player = fixture(['/artist/track-1'], 0, {
    clearAfter: 80,
    shouldAppend: (path, attempt) => attempt > 1 || !dropped.has(path)
  });
  const tracks = Array.from({ length: 60 }, (_, index) => player.playlistTrack(`/artist/track-${index + 1}`));
  const added = await player.buildNativeQueue(tracks, { status: {}, progress: {} }, () => {});
  assert.equal(added, 60);
  assert.equal(player.clearClicks(), 2);
  assert.equal(player.isPaused(), false);
});

test('builds a 100-track queue in batches and verifies the regular layout without a full scan', async () => {
  const player = fixture(['/artist/track-1'], 0, { clearAfter: 80, footerHeight: 80, needsScrollToResize: true });
  const tracks = Array.from({ length: 100 }, (_, index) => player.playlistTrack(`/artist/track-${index + 1}`));
  const statuses = [];
  const status = { set textContent(value) { statuses.push(value); } };
  const added = await player.buildNativeQueue(tracks, { status, progress: {} }, () => {});
  assert.equal(added, 100);
  assert.equal(player.clearClicks(), 1);
  assert.ok(statuses.includes('Проверка Next up…'));
  assert.ok(!statuses.some(text => text.includes('прочитано')));
  assert.ok(player.elapsed() < 800, 'successful queue build should only yield between batches and sampled pages');
});

test('starts the verified queue and returns its size when a track was rejected twice', async () => {
  const player = fixture(['/artist/first'], 0, {
    clearAfter: 0,
    shouldAppend: path => path !== '/artist/rejected'
  });
  const tracks = ['/artist/first', '/artist/rejected', '/artist/last'].map(player.playlistTrack);
  const skipped = [];
  const added = await player.buildNativeQueue(tracks, { status: {}, progress: {} }, () => {}, skipped);
  assert.equal(added, 2);
  assert.equal(player.clearClicks(), 2);
  assert.equal(player.isPaused(), false);
  assert.deepEqual(skipped.map(entry => entry.track.path), ['/artist/rejected']);
  assert.equal(skipped[0].reason, 'SoundCloud не добавил в Next up');
});

test('starts the first shuffled track before adding even when the previous track was paused', async () => {
  const player = fixture(['/artist/old'], 0, { clearAfter: 80, initiallyPaused: true });
  const tracks = ['/artist/first', '/artist/next', '/artist/last'].map(player.playlistTrack);
  assert.equal(await player.buildNativeQueue(tracks, { status: {}, progress: {} }, () => {}), 3);
  assert.deepEqual(player.appendPlayback, [true, true]);
});

test('continues building if SoundCloud advances to the next dispatched track', async () => {
  const player = fixture(['/artist/first'], 0, { clearAfter: 80, advanceOnAppend: true });
  const tracks = ['/artist/first', '/artist/next', '/artist/last'].map(player.playlistTrack);
  assert.equal(await player.buildNativeQueue(tracks, { status: {}, progress: {} }, () => {}), 3);
  assert.equal(player.clearClicks(), 1);
});

test('does not resume playback if the listener pauses during queue building', async () => {
  const player = fixture(['/artist/first'], 0, { clearAfter: 80, pauseOnAppend: true });
  const tracks = ['/artist/first', '/artist/next'].map(player.playlistTrack);
  assert.equal(await player.buildNativeQueue(tracks, { status: {}, progress: {} }, () => {}), 2);
  assert.equal(player.isPaused(), true);
});

test('keeps the early first track paused if the listener pauses it while pages load', async () => {
  const player = fixture(['/artist/first'], 0, { clearAfter: 80, initiallyPaused: true });
  const tracks = ['/artist/first', '/artist/next'].map(player.playlistTrack);
  assert.equal(await player.buildNativeQueue(tracks, { status: {}, progress: {} }, () => {}, [], true), 2);
  assert.deepEqual(player.appendPlayback, [false]);
  assert.equal(player.isPaused(), true);
});

test('shows skipped tracks and their reasons in playlist order, and clears old results', () => {
  function element() {
    return {
      children: [],
      append(child) { this.children.push(child); },
      replaceChildren() { this.children.length = 0; }
    };
  }
  const runtime = vm.createContext({ scShuffleQueue: {}, document: { createElement: element } });
  const { showSkipped } = loadContent(runtime);
  const controls = { skippedSummary: element(), skippedList: element() };
  showSkipped(controls, [
    { track: { position: 9, title: 'Повторный трек' }, reason: 'Повтор в плейлисте' },
    { track: { position: 2, title: 'Недоступный трек' }, reason: 'Недоступен для воспроизведения' }
  ]);
  assert.equal(controls.skippedSummary.textContent, 'Пропущено: 2');
  assert.deepEqual(controls.skippedList.children.map(item => item.children.map(child => child.textContent)), [
    ['Недоступный трек', 'Недоступен для воспроизведения'],
    ['Повторный трек', 'Повтор в плейлисте']
  ]);
  showSkipped(controls, []);
  assert.equal(controls.skippedSummary.textContent, 'Пропущено: 0');
  assert.equal(controls.skippedList.children[0].textContent, 'Нет пропущенных треков');
});
