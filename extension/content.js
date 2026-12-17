(() => {
  const { createQueue } = globalThis.scShuffleQueue;
  const playlist = {
    list: '.listenDetails__trackList .trackList__list',
    row: '.trackList__item',
    title: '.trackItem__trackTitle',
    readyPlay: '.trackItem.m-playable .playButton'
  };
  const likes = {
    list: '.collectionSection__list :is(.badgeList, .soundList).lazyLoadingList > .lazyLoadingList__list',
    row: '.badgeList__item, .soundList__item',
    title: 'a.playableTile__mainHeading, a.soundTitle__title',
    readyPlay: '.playButton'
  };
  const inlineAdd = '.moreActions__button.addToNextUp';
  const currentTitle = '.playbackSoundBadge__titleLink';
  const queueScroller = '.queue.m-visible .queue__scrollableInner';
  const queueItem = '.queue__itemWrapper:not(.queue__fallback)';
  const queueNotice = '.gritter-item-wrapper:has(.gritter-with-image > p.sc-text-secondary > a[href=""][aria-role="button"])';
  const nativeQueueRowHeight = 56;
  const playlistPattern = /^\/[^/]+\/sets\/[^/]+(?:\/s-[^/]+)?\/?$/;
  const find = (selector, root = document) => root.querySelector(selector);
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  let busy = false;
  let panel;
  let mountedList;
  let page;

  function make(tag, label, parent) {
    const element = document.createElement(tag);
    element.textContent = label;
    parent.append(element);
    return element;
  }

  function mount() {
    if (panel?.isConnected && mountedList?.isConnected && page === location.pathname) return;
    const source = /^\/you\/likes\/?$/.test(location.pathname) ? likes :
      playlistPattern.test(location.pathname) ? playlist : null;
    if (!source) return;
    const list = find(source.list);
    if (!list || !find(source.row, list)) return;
    panel?.remove();
    page = location.pathname;
    mountedList = list;
    panel = document.createElement('section');
    panel.className = 'scsf-panel';
    panel.setAttribute('aria-label', 'ScSF');
    list.before(panel);

    const toolbar = make('div', '', panel);
    toolbar.className = 'scsf-toolbar';
    const buttons = make('div', '', toolbar);
    buttons.className = 'scsf-buttons';
    const all = make('button', source === likes ? 'Перемешать лайки' : 'Перемешать весь плейлист', buttons);
    const recent = make('button', source === likes ? 'Сначала 20 новых лайков' : 'Сначала последние 20', buttons);
    all.type = recent.type = 'button';
    recent.title = source === likes ? 'Перемешать 20 последних лайков, затем остальные треки' :
      'Перемешать последние 20 позиций, затем остальные треки';
    const skipped = make('details', '', toolbar);
    skipped.className = 'scsf-skipped';
    const skippedSummary = make('summary', 'Пропущено: 0', skipped);
    const skippedList = make('ul', '', skipped);
    const status = make('p', '', panel);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const progress = make('progress', '', panel);
    progress.setAttribute('aria-label', 'Подготовка очереди');
    progress.hidden = true;
    const controls = { buttons: [all, recent], status, progress, skipped, skippedSummary, skippedList };
    showSkipped(controls, []);
    all.onclick = () => run(false, controls, source);
    recent.onclick = () => run(true, controls, source);
  }

  async function until(read, timeout, signal, pollInterval = 45) {
    const deadline = Date.now() + timeout;
    while (true) {
      signal();
      const value = read();
      if (value) return value;
      if (Date.now() >= deadline) return null;
      await delay(pollInterval);
    }
  }

  function show(controls, text, count, total) {
    controls.status.textContent = text;
    controls.progress.hidden = !total;
    if (total) {
      controls.progress.max = total;
      controls.progress.value = count;
    }
  }

  function showSkipped(controls, entries) {
    controls.skippedSummary.textContent = `Пропущено: ${entries.length}`;
    controls.skippedList.replaceChildren();
    if (!entries.length) {
      make('li', 'Нет пропущенных треков', controls.skippedList);
      return;
    }

    for (const { track, reason } of entries.slice().sort((a, b) => a.track.position - b.track.position)) {
      const item = make('li', '', controls.skippedList);
      make('span', track.title, item);
      make('small', reason, item);
    }
  }

  function readRows(list, source) {
    return Array.from(list.querySelectorAll(source.row), (row, index) => {
      const title = find(source.title, row);
      const path = trackPath(title);
      const unavailable = Boolean(find(
        '.trackItem.m-disabled, .playableTile.m-disabled, .playButton:is(.sc-button-disabled, [disabled], [aria-disabled="true"])',
        row
      ));
      const playable = Boolean(path && !unavailable && find(source.readyPlay, row));
      return {
        row,
        position: index + 1,
        title: title?.textContent.trim() ||
          find('.trackItem__image [aria-label], .playableTile__artworkLink [aria-label]', row)
            ?.getAttribute('aria-label') || `Трек №${index + 1}`,
        path,
        playable,
        pending: !playable && !unavailable
      };
    });
  }

  function trackPath(link) {
    // Playlist and queue links may include different access suffixes.
    return link?.pathname.replace(/(^\/[^/]+\/[^/]+)\/s-[^/]+\/?$/, '$1').replace(/\/$/, '');
  }

  function firstCandidates(tracks, recentFirst, source, total) {
    let candidates = tracks;
    if (recentFirst) {
      candidates = source === likes ? tracks.slice(0, 20) : tracks.slice(Math.max(0, total - 20));
    }
    return createQueue(candidates, false);
  }

  function trimLikesGridPadding(list, tracks) {
    if (!tracks.length || !list.parentElement.matches?.('.badgeList')) return tracks;
    const top = tracks[0].row.offsetTop;
    const nextRow = tracks.findIndex(track => track.row.offsetTop !== top);
    const columns = nextRow < 0 ? tracks.length : nextRow;
    if (columns < 2 || tracks.length % columns !== 0) return tracks;

    // At the end of Likes, SoundCloud pads the last grid row with empty tiles.
    let end = tracks.length;
    while (end > 0 && tracks[end - 1].pending &&
           tracks[end - 1].row.firstElementChild?.classList.contains('audibleTilePlaceholder')) end--;
    const padding = tracks.length - end;
    return padding > 0 && padding < columns && !tracks[end - 1].pending ? tracks.slice(0, end) : tracks;
  }

  async function collect(list, controls, signal, source = playlist, onRows = () => {}) {
    const likedTracks = source === likes;
    const counter = likedTracks ? null : find('.genericTrackCount__title');
    let total = likedTracks ? null : Number(counter?.textContent.replace(/[^0-9]/g, ''));
    if (!likedTracks && (!Number.isSafeInteger(total) || total < 1)) {
      throw new Error('SoundCloud не показал число треков. Обновите страницу и попробуйте снова.');
    }

    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    try {
      let tracks = readRows(list, source);
      onRows(tracks, total);
      const loader = () => find('.loading', likedTracks ? list.parentElement : list.closest('.trackList'));
      while (likedTracks ? loader() : tracks.length < total) {
        signal();
        const loaded = tracks.length;
        if (likedTracks) show(controls, `Загрузка лайков · ${loaded} треков`);
        else show(controls, `Загрузка плейлиста · ${loaded} из ${total}`, loaded, total);
        const trigger = loader() ?? tracks.at(-1)?.row ?? list;
        trigger.scrollIntoView({ block: 'center', behavior: 'instant' });
        const extended = await until(() => {
          const current = list.querySelectorAll(source.row).length;
          return (current > loaded || (likedTracks && !loader())) && readRows(list, source);
        }, 12_000, signal);
        if (!extended) {
          if (likedTracks) {
            throw new Error(`SoundCloud остановил загрузку лайков на ${loaded} треках. Попробуйте снова.`);
          }
          break;
        }
        tracks = extended;
        onRows(tracks, total);
      }

      if (likedTracks) total = tracks.length;
      // Some rows omit their displayed number. The list itself preserves playlist order.
      if (tracks.length !== total) {
        throw new Error(`Счётчик SoundCloud показывает ${total} треков, а загружено ${tracks.length} строк. Обновите страницу и попробуйте снова.`);
      }

      // The playlist inserts empty rows before the track data and controls arrive.
      // A matching row count alone does not mean the playlist is ready to shuffle.
      let ready = tracks.filter(track => !track.pending).length;
      if (ready < total) {
        const metadataDeadline = Date.now() + 12_000;
        show(controls, `Загрузка данных треков · ${ready} из ${total}`, ready, total);
        const checkMetadata = () => {
          const current = readRows(list, source);
          if (current.length !== total) return false;
          tracks = current;
          const loaded = tracks.filter(track => !track.pending).length;
          if (loaded !== ready) {
            ready = loaded;
            show(controls, `Загрузка данных треков · ${ready} из ${total}`, ready, total);
            onRows(tracks, total);
          }
          return ready === total;
        };
        if (!(await until(checkMetadata, 1800, signal, 120))) {
          // Revisit stalled cards so SoundCloud can load them when they enter the viewport.
          const positions = tracks.filter(track => track.pending).map(track => track.position);
          const first = tracks[positions[0] - 1];
          const bounds = first.row.getBoundingClientRect?.();
          if (bounds && bounds.top >= 0 && bounds.bottom <= window.innerHeight && total > 1) {
            const otherEnd = first.position <= total / 2 ? tracks.at(-1) : tracks[0];
            otherEnd.row.scrollIntoView({ block: 'center', behavior: 'instant' });
            await delay(120);
          }
          const deadline = Math.min(metadataDeadline, Date.now() + 4000);
          for (const position of positions) {
            signal();
            if (Date.now() >= deadline || checkMetadata()) break;
            const track = tracks[position - 1];
            if (!track.pending) continue;
            const bounds = track.row.getBoundingClientRect?.();
            if (bounds && bounds.top >= 0 && bounds.bottom <= window.innerHeight) continue;
            if (!track.row.scrollIntoView) continue;
            track.row.scrollIntoView({ block: 'center', behavior: 'instant' });
            await delay(120);
          }
          const realRows = likedTracks ? trimLikesGridPadding(list, tracks) : tracks;
          const onlyGridPadding = realRows.length < tracks.length && realRows.every(track => !track.pending);
          const timeLeft = Math.max(0, metadataDeadline - Date.now());
          await until(checkMetadata, onlyGridPadding ? Math.min(timeLeft, 2400) : timeLeft, signal, 120);
        }
      }
      return likedTracks ? trimLikesGridPadding(list, tracks) : tracks;
    } finally {
      if (list.isConnected) window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
    }
  }

  function currentPath() {
    return trackPath(find(currentTitle));
  }

  async function startFirst(queue, signal, skipped) {
    for (const [index, track] of queue.slice(0, 5).entries()) {
      signal();
      const current = currentPath() === track.path;
      const play = current ? find('.playControls__play') : find('.playButton', track.row);
      if (play) {
        if (!current || !play.classList.contains('playing')) play.click();
        const playing = await until(() => currentPath() === track.path &&
          find('.playControls__play')?.classList.contains('playing'), 2400, signal);
        if (playing) return index;
      }
      skipped.push({ track, reason: 'Не удалось запустить воспроизведение' });
    }
    throw new Error('SoundCloud не запустил трек. Проверьте, что он воспроизводится вручную в этой вкладке.');
  }

  function openNativeQueue() {
    if (!find('.queue.m-visible')) find('.playbackSoundBadge__showQueue')?.click();
  }

  function queueRowForPath(holder, path) {
    if (currentPath() === path) {
      const active = find('.queueItemView.m-active', holder)?.closest(queueItem);
      if (active) return active;
    }
    return Array.from(holder.querySelectorAll(queueItem))
      .find(row => trackPath(find('a.sc-link-primary', row)) === path);
  }

  function hasNoUpcomingTracks(path) {
    const scroller = find(queueScroller);
    if (!scroller || currentPath() !== path) return false;
    const holder = find('.queue__itemsHeight', scroller);
    if (!holder) return false;
    const listBounds = holder.getBoundingClientRect();
    const footer = find('.queue__fallback', holder)?.getBoundingClientRect();
    const footerInList = footer?.height > 0 && footer.top >= listBounds.top - 1 &&
      footer.bottom <= listBounds.bottom + 1;
    const active = queueRowForPath(holder, path);
    if (active) {
      const bounds = active.getBoundingClientRect();
      const endOfTracks = footerInList ? footer.top : listBounds.bottom;
      if (bounds.height > 0 && Math.abs(bounds.bottom - endOfTracks) < 2) return true;
    }

    // The browser can retain the scroll range of the old queue after Clear.
    // The list height then reflects the new queue while the footer still has
    // an old transform. One row plus the footer means there is no upcoming track.
    if (footer?.height > 0 && Math.abs(listBounds.height - footer.height - nativeQueueRowHeight) < 2) {
      scroller.scrollTop = 0;
      return true;
    }

    const actualEnd = footerInList ? footer.bottom - listBounds.top : listBounds.height;
    const tailTop = Math.max(0, actualEnd - Math.max(scroller.clientHeight, nativeQueueRowHeight * 2));
    if (Math.abs(scroller.scrollTop - tailTop) > 1) scroller.scrollTop = tailTop;
    return false;
  }

  async function clearNativeQueue(first, signal) {
    const checkCurrent = () => {
      signal();
      if (currentPath() !== first.path) {
        throw new Error('Трек сменился до очистки Next up. Перемешивание остановлено.');
      }
    };
    try {
      const clearSelector = '.queue.m-visible .queue__clear';
      for (const timeout of [2500, 4000]) {
        checkCurrent();
        openNativeQueue();
        const clear = await until(() => find(queueScroller) && find(clearSelector), 2500, checkCurrent);
        if (!clear) throw new Error('Не удалось открыть штатную очередь Next up.');
        clear.click();
        await delay(120);
        const scroller = find(queueScroller);
        if (scroller) scroller.scrollTop = 0;
        if (await until(() => hasNoUpcomingTracks(first.path), timeout, checkCurrent)) {
          return find(queueScroller)?.scrollTop;
        }
        find('.queue.m-visible .queue__hide')?.click();
        await delay(120);
      }
      throw new Error('SoundCloud оставил старые треки в Next up или не показал текущий трек после очистки.');
    } finally {
      find('.queue.m-visible .queue__hide')?.click();
    }
  }

  async function append(track, signal) {
    signal();
    let add = find('.addToNextUp', track.row);
    if (!add) {
      const more = find('.sc-button-more', track.row);
      if (!more || !track.row.isConnected) return;
      const existing = new Set(document.querySelectorAll(inlineAdd));
      more.click();
      add = await until(() => [...document.querySelectorAll(inlineAdd)]
        .find(button => !existing.has(button)), 1300, signal, 16);
      if (!add) return;
    }
    add.click();
  }

  function readQueueRow(item, origin) {
    const bounds = item.getBoundingClientRect();
    return {
      path: trackPath(find('a.sc-link-primary', item)),
      top: bounds.top - origin,
      bottom: bounds.bottom - origin
    };
  }

  function readQueuePage(holder, scroller, cursor) {
    const bounds = holder.getBoundingClientRect();
    const rows = Array.from(holder.querySelectorAll(queueItem), item => readQueueRow(item, bounds.top))
      .sort((left, right) => left.top - right.top);
    const anchor = rows.findIndex(row => row.path === cursor.path && Math.abs(row.top - cursor.top) < 1);
    if (anchor < 0) return null;

    // Each read overlaps the previous one at its last track. A separator or a
    // variable row height must not change the order assigned to the next track.
    const visibleEnd = scroller.scrollTop + scroller.clientHeight;
    const next = rows.slice(anchor + 1).filter(row => row.top < visibleEnd);
    if (next.length) return next;
    const footer = find('.queue__fallback', holder)?.getBoundingClientRect();
    const atBottom = visibleEnd >= scroller.scrollHeight - 1;
    if (atBottom && (cursor.bottom >= bounds.height - 1 ||
        (footer && footer.top >= bounds.top + cursor.bottom - 1 && footer.bottom >= bounds.bottom - 1))) {
      return [];
    }
    return null;
  }

  async function checkQueueLayout(tracks, holder, scroller, first, signal) {
    const height = first.bottom - first.top;
    if (height <= 0) return false;
    if (tracks.length > 20 && scroller.clientHeight < height * 4) {
      // The pane can still use the height of the old one-row queue until its first scroll.
      scroller.scrollTop = first.top + height;
      await until(() => scroller.clientHeight >= height * 4, 2000, signal, 16);
    }
    const pageSize = Math.max(1, Math.floor(scroller.clientHeight / height) - 1);
    if (!Number.isFinite(pageSize) || scroller.clientHeight < height) return false;

    const expectedEnd = first.top + height * tracks.length;
    const totalHeight = holder.getBoundingClientRect().height;
    if (expectedEnd > totalHeight + 1 || totalHeight - expectedEnd > height * 2) return false;

    // Native rows share a fixed slot height. Check the starting block, a
    // middle page and the end. Any irregular layout uses the full DOM scan.
    const prefix = Math.min(20, tracks.length);
    const ranges = [];
    for (let offset = 0; offset < prefix; offset += pageSize) {
      ranges.push([offset, Math.min(offset + pageSize, prefix)]);
    }
    if (prefix < tracks.length) {
      const middle = Math.floor(tracks.length / 2);
      ranges.push([middle, Math.min(middle + pageSize, tracks.length)]);
    }
    ranges.push([Math.max(prefix, tracks.length - pageSize), tracks.length]);

    for (const [from, to] of ranges) {
      if (from === to) continue;
      scroller.scrollTop = first.top + from * height;
      const matched = await until(() => {
        const bounds = holder.getBoundingClientRect();
        const rows = new Map(Array.from(holder.querySelectorAll(queueItem), item => {
          const row = readQueueRow(item, bounds.top);
          return [Math.round((row.top - first.top) / height), row];
        }));
        const matches = tracks.slice(from, to).every((track, offset) => {
          const row = rows.get(from + offset);
          return row?.path === track.path &&
            Math.abs(row.top - first.top - (from + offset) * height) < 1;
        });
        if (!matches || to !== tracks.length) return matches;
        const last = rows.get(to - 1);
        const footer = find('.queue__fallback', holder)?.getBoundingClientRect();
        return Math.abs(last.bottom - bounds.height) < 1 ||
          (footer && Math.abs(footer.top - bounds.top - last.bottom) < 1 &&
            Math.abs(footer.bottom - bounds.bottom) < 1);
      }, 1600, signal, 16);
      if (!matched) return false;
    }
    return true;
  }

  async function readNativeQueue(tracks, controls, signal, clearedScrollTop) {
    openNativeQueue();
    let scroller;
    let start;
    try {
      scroller = await until(() => find(queueScroller), 2500, signal);
      if (!scroller) throw new Error('Не удалось проверить очередь Next up.');
      if (clearedScrollTop !== undefined) scroller.scrollTop = clearedScrollTop;
      const holder = find('.queue__itemsHeight', scroller);
      if (!holder) throw new Error('SoundCloud изменил разметку очереди Next up.');
      const first = await until(() => queueRowForPath(holder, tracks[0].path), 2500, signal);
      if (!first) throw new Error('SoundCloud не показал первый трек в Next up.');
      let cursor = readQueueRow(first, holder.getBoundingClientRect().top);
      start = cursor.top;
      const paths = [tracks[0].path];
      show(controls, 'Проверка Next up…', 0, tracks.length);
      if (await checkQueueLayout(tracks, holder, scroller, cursor, signal)) return tracks.map(track => track.path);
      while (true) {
        signal();
        show(controls, `Проверка Next up · прочитано ${paths.length}`, paths.length, tracks.length);
        scroller.scrollTop = cursor.top;
        await delay(45);
        const next = await until(() => readQueuePage(holder, scroller, cursor), 3000, signal);
        if (!next) {
          throw new Error(`SoundCloud не показал продолжение Next up после позиции ${paths.length}.`);
        }
        if (!next.length) return paths;
        paths.push(...next.map(row => row.path));
        cursor = next.at(-1);
      }
    } finally {
      if (start !== undefined) scroller.scrollTop = start;
      find('.queue.m-visible .queue__hide')?.click();
    }
  }

  function disableNativeModes() {
    find('button.shuffleControl.m-shuffling')?.click();
    find('button.repeatControl.m-one')?.click();
    find('button.repeatControl.m-all')?.click();
  }

  async function buildNativeQueue(queue, controls, signal, skipped = [], alreadyStarted = false) {
    disableNativeModes();
    const order = alreadyStarted ? queue : queue.slice(await startFirst(queue, signal, skipped));
    const [first, ...remaining] = order;
    const dispatched = new Set([first.path]);
    const checkPlayback = () => {
      signal();
      if (!dispatched.has(currentPath())) {
        throw new Error('Плеер переключился на трек из другой очереди. Перемешивание остановлено.');
      }
    };
    let actual;
    for (const retry of [false, true]) {
      if (retry && currentPath() !== first.path) break;
      const label = retry ? 'Повторная сборка Next up' : 'Сборка Next up';
      show(controls, `${label}…`);
      const clearedScrollTop = await clearNativeQueue(first, signal);
      for (const [index, track] of remaining.entries()) {
        if (index % 10 === 0) {
          show(controls, `${label} · ${index + 1} из ${order.length}`, index + 1, order.length);
        }
        checkPlayback();
        dispatched.add(track.path);
        await append(track, checkPlayback);
        // The native click is synchronous. Yield between batches to let
        // SoundCloud paint, and pace individual clicks only on recovery.
        if (retry || (index + 1) % 8 === 0) await delay(retry ? 55 : 0);
      }
      await delay(0);
      actual = await readNativeQueue(order, controls, checkPlayback, clearedScrollTop);
      if (actual.length === order.length && order.every((track, index) => track.path === actual[index])) break;
    }

    // SoundCloud can reject individual tracks. Check that the retained tracks
    // still follow the requested order.
    const positions = new Map(order.map((track, index) => [track.path, index]));
    let previous = -1;
    for (const [index, path] of actual.entries()) {
      const position = positions.get(path);
      if (position === undefined || position <= previous) {
        throw new Error(`SoundCloud изменил порядок Next up на позиции ${index + 1}.`);
      }
      previous = position;
    }

    checkPlayback();
    const added = new Set(actual);
    for (const track of order) {
      if (!added.has(track.path)) skipped.push({ track, reason: 'SoundCloud не добавил в Next up' });
    }
    return actual.length;
  }

  async function run(recentFirst, controls, source) {
    if (busy) return;
    const path = location.pathname;
    const list = find(source.list);
    if (!list) return;
    const filter = source === likes ? find('.collectionSection input') : null;
    const filterValue = filter?.value;
    let active = true;
    const signal = () => {
      if (!active || location.pathname !== path || !list.isConnected) {
        throw new Error('Страница со списком треков изменилась.');
      }
      if (filter?.value !== filterValue) throw new Error('Фильтр лайков изменился. Запустите перемешивание снова.');
    };

    busy = true;
    let building = false;
    let opening;
    const skipped = [];
    controls.skipped.open = false;
    showSkipped(controls, skipped);
    for (const button of controls.buttons) button.disabled = true;
    try {
      show(controls, 'Проверяю список треков…');
      const tracks = await collect(list, controls, signal, source, (loaded, total) => {
        if (opening) return;
        const candidates = firstCandidates(loaded, recentFirst, source, total);
        if (!candidates.length) return;
        building = true;
        document.body.classList.add('scsf-preparing');
        disableNativeModes();
        opening = startFirst(candidates, signal, []).then(index => candidates[index], () => undefined);
      });
      const started = await opening;
      signal();
      for (const track of tracks) {
        if (!track.playable) {
          skipped.push({
            track,
            reason: track.pending ? 'SoundCloud не загрузил данные трека' : 'Недоступен для воспроизведения'
          });
        }
      }
      const seen = new Set();
      // The Likes grid displays newest first; playlists add new tracks at the end.
      const orderedTracks = source === likes && recentFirst ? tracks.slice().reverse() : tracks;
      const queue = createQueue(orderedTracks, recentFirst).filter(track => {
        if (seen.has(track.path)) {
          skipped.push({ track, reason: 'Повтор в плейлисте' });
          return false;
        }
        seen.add(track.path);
        return true;
      });
      const firstIndex = started ? queue.findIndex(track => track.path === started.path) : -1;
      if (firstIndex > 0) queue.unshift(...queue.splice(firstIndex, 1));
      showSkipped(controls, skipped);
      if (!queue.length) throw new Error('В списке нет доступных треков.');

      building = true;
      document.body.classList.add('scsf-preparing');
      show(controls, 'Сборка штатной очереди Next up…', 0, queue.length);
      const added = await buildNativeQueue(queue, controls, signal, skipped, firstIndex >= 0);
      show(controls, `В очереди ${added} из ${tracks.length} треков.`);
    } catch (error) {
      show(controls, error.message);
    } finally {
      active = false;
      showSkipped(controls, skipped);
      if (building) {
        const notices = find('#gritter-notice-wrapper');
        for (const notice of notices?.querySelectorAll(queueNotice) ?? []) {
          notice.classList.add('scsf-queue-notice');
        }
        document.body.classList.remove('scsf-preparing');
      }
      for (const button of controls.buttons) button.disabled = false;
      busy = false;
    }
  }

  mount();
  // SoundCloud reuses the document during navigation between playlists.
  const observer = new MutationObserver(mount);
  observer.observe(document.body, { childList: true, subtree: true });
})();
