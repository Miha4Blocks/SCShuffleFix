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
    '  globalThis.testQueue = { collect, clearNativeQueue, readNativeQueue, buildNativeQueue };\n})();'), runtime);
  return runtime.testQueue;
}

function fixture(paths, activeIndex, {
  clearAfter = Infinity, keepHistory = false, ignoreFirstClear = false,
  variableHeight = false, footerHeight = 0, shouldAppend = () => true
} = {}) {
  const rowHeight = index => variableHeight && index % 5 === 0 ? 72 : 56;
  const rowTop = index => Array.from({ length: index }, (_, offset) => rowHeight(offset))
    .reduce((sum, height) => sum + height, 0) + (variableHeight && index > 20 ? 37 : 0);
  let visible = false;
  let elapsed = 0;
  let clearedAt = Infinity;
  let clearClicks = 0;
  let paused = false;
  let scrollTop = rowTop(activeIndex);
  let paintedScrollTop = scrollTop;
  const scroller = {
    clientHeight: 448,
    get scrollHeight() { return Math.max(this.clientHeight, rowTop(paths.length) + footerHeight); },
    get scrollTop() { return Math.min(scrollTop, this.scrollHeight - this.clientHeight); },
    set scrollTop(value) { scrollTop = value; },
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
            return { top, bottom: top + height };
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
        const { bottom } = this.getBoundingClientRect();
        return { getBoundingClientRect: () => ({ top: bottom - footerHeight, bottom }) };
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
        case '.playbackSoundBadge__titleLink': return { pathname: paths[activeIndex] };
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
      }
      paintedScrollTop = scroller.scrollTop;
      callback();
    }
  });
  const playlistTrack = pathname => ({
    path: pathname,
    row: {
      querySelector(selector) {
        if (selector === '.trackItem__play .playButton') return {};
        if (selector === '.trackItem .addToNextUp') {
          return { click() { if (shouldAppend(pathname, clearClicks)) paths.push(pathname); } };
        }
      }
    }
  });
  return {
    ...loadContent(runtime), playlistTrack, isPaused: () => paused,
    elapsed: () => elapsed, clearClicks: () => clearClicks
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

test('waits for delayed Clear before building the new queue', async () => {
  const player = fixture(['/artist/history', '/artist/first', '/artist/old-next'], 1, { clearAfter: 450 });
  await player.clearNativeQueue({ path: '/artist/first' }, () => {});
  assert.ok(player.elapsed() >= 450);
  assert.ok(player.isPaused());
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
  assert.ok(player.isPaused());
});

test('clear still fails when a previous upcoming track stays in the queue', async () => {
  const player = fixture(['/artist/history', '/artist/first', '/artist/old-next'], 1);
  await assert.rejects(player.clearNativeQueue({ path: '/artist/first' }, () => {}), /оставил старые треки/);
  assert.equal(player.clearClicks(), 2);
});

test('reads 500 tracks in screen order through a virtual queue with history and uneven layout', async () => {
  const tracks = Array.from({ length: 500 }, (_, index) => ({ path: `/artist/track-${index}` }));
  const paths = tracks.map(({ path }) => path);
  paths[0] += '/s-shared/';
  const player = fixture(['/artist/history', ...paths], 1, { variableHeight: true, footerHeight: 80 });
  const actual = await player.readNativeQueue(tracks, { status: {}, progress: {} }, () => {});
  assert.deepEqual(Array.from(actual), tracks.map(track => track.path));
});

test('retries the same queue when SoundCloud drops position 21 on the first attempt', async () => {
  const player = fixture(['/artist/track-1'], 0, {
    clearAfter: 80,
    shouldAppend: (path, attempt) => attempt > 1 || path !== '/artist/track-21'
  });
  const tracks = Array.from({ length: 60 }, (_, index) => player.playlistTrack(`/artist/track-${index + 1}`));
  const added = await player.buildNativeQueue(tracks, { status: {}, progress: {} }, () => {});
  assert.equal(added, 60);
  assert.equal(player.clearClicks(), 2);
  assert.equal(player.isPaused(), false);
});

test('starts the verified queue and returns its size when a track was rejected twice', async () => {
  const player = fixture(['/artist/first'], 0, {
    clearAfter: 0,
    shouldAppend: path => path !== '/artist/rejected'
  });
  const tracks = ['/artist/first', '/artist/rejected', '/artist/last'].map(player.playlistTrack);
  const added = await player.buildNativeQueue(tracks, { status: {}, progress: {} }, () => {});
  assert.equal(added, 2);
  assert.equal(player.clearClicks(), 2);
  assert.equal(player.isPaused(), false);
});
