globalThis.scShuffleQueue = (() => {
  function shuffle(items, random) {
    const result = items.slice();
    for (let index = result.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1));
      [result[index], result[other]] = [result[other], result[index]];
    }
    return result;
  }

  function createQueue(tracks, recentFirst, random = Math.random) {
    if (!recentFirst) return shuffle(tracks.filter(track => track.playable), random);

    // Positions refer to the playlist, including any unavailable tracks.
    const recent = tracks.slice(-20).filter(track => track.playable);
    const earlier = tracks.slice(0, -20).filter(track => track.playable);
    return [...shuffle(recent, random), ...shuffle(earlier, random)];
  }

  return { createQueue };
})();
