// Pure parsing and matching. No DOM or chrome.* here, so it runs under Node for tests.
//
// Accepted line shapes (label is "<where> · <machine> – <players>"):
//   1:36 Round 1 · Pharaoh – Indigo I., Drew D., Finley F., Alex A.
//   2:39:08 A Finals – Semifinals – Group 2 · Sing Along – Finley F., Harper H.
//   https://youtu.be/MsUegzX0a1c?t=96 Round 1 · Pharaoh – Indigo I., Drew D.
//   https://youtu.be/MsUegzX0a1c?t=96          (no label: pick the game by hand)
(function (root) {
  const DASH = /\s+[–—-]\s+/;

  function parseYouTubeId(text) {
    const m = String(text).match(
      /(?:youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|live\/|embed\/)|youtu\.be\/)([\w-]{6,})/
    );
    return m ? m[1] : '';
  }

  // "1:02:03", "2:03", "1h2m3s", "90s", "90" -> seconds
  function parseTime(text) {
    const s = String(text).trim();
    if (/^\d+(:\d{1,2}){1,2}$/.test(s)) {
      return s.split(':').reduce((total, part) => total * 60 + Number(part), 0);
    }
    const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
    if (!m || !s) return null;
    return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  }

  function parseUrlTime(url) {
    const m = url.match(/[?&#](?:t|start)=([0-9hms]+)/);
    return m ? parseTime(m[1]) : null;
  }

  function parseLabel(text) {
    const dot = text.indexOf(' · ');
    if (dot < 0) return null;
    const where = text.slice(0, dot).trim().split(DASH);
    const what = text.slice(dot + 3).trim().split(DASH);
    if (what.length < 2) return null;

    const groupMatch = where[where.length - 1].match(/^Group\s+(\d+)$/i);
    const group = groupMatch ? Number(groupMatch[1]) : null;
    if (groupMatch) where.pop();

    const round = where.pop();
    if (!round) return null;
    return {
      tournamentLabel: where.join(' ') || null,
      round,
      group,
      // Players come after the last dash, so a machine name may itself contain one.
      machine: what.slice(0, -1).join(' - '),
      players: what[what.length - 1].split(',').map((p) => p.trim()).filter(Boolean),
    };
  }

  function parseLine(line, defaultVideoId) {
    const text = line.trim();
    const url = text.match(/https?:\/\/\S*(?:youtube\.com|youtu\.be)\S*/);
    if (url) {
      const youtubeId = parseYouTubeId(url[0]);
      if (!youtubeId) return null;
      const rest = text.replace(url[0], '').replace(/^[\s:–—-]+/, '').trim();
      return { text, youtubeId, seconds: parseUrlTime(url[0]) ?? 0, label: parseLabel(rest) };
    }
    const stamp = text.match(/^(\d{1,2}(?::\d{2}){1,2})\s+(.+)$/);
    if (!stamp) return null;
    const label = parseLabel(stamp[2]);
    if (!label) return null; // e.g. the "0:00 Carpool Turbo Tuesday" chapter heading
    return { text, youtubeId: defaultVideoId || '', seconds: parseTime(stamp[1]), label };
  }

  function parseList(text, defaultVideoId) {
    return String(text)
      .split(/\r?\n/)
      .map((line) => parseLine(line, defaultVideoId))
      .filter(Boolean)
      .map((row, i) => ({ ...row, id: i }));
  }

  const norm = (s) =>
    String(s)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

  // "Indigo Ivy" and "Indigo I." both become "harrison m".
  function playerKey(name) {
    const words = String(name).trim().split(/\s+/).map(norm).filter(Boolean);
    if (words.length < 2) return words[0] || '';
    return `${words[0]} ${words[words.length - 1][0]}`;
  }

  // Description lines don't always list players in game order, so compare as sets.
  function sameMembers(a, b) {
    const x = [...a].sort();
    const y = [...b].sort();
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }

  // Which tournaments a line can belong to. tournaments[0] is the main (qualifying) one and
  // the rest are its linked finals in link order, so "A Finals" is [1] and "B Finals" is [2]
  // even when Match Play names them "Finals for ..." and "B-Finals for ...".
  function candidateTournaments(label, tournaments) {
    const [main, ...finals] = tournaments;
    const hasRound = (t) => t.rounds.some((r) => norm(r.name) === norm(label.round));
    if (!label.tournamentLabel) {
      // An unprefixed finals round ("Quarterfinals – Group 1") lives in a finals tournament.
      return hasRound(main) ? [main] : finals.filter(hasRound);
    }
    const want = norm(label.tournamentLabel);
    const named =
      tournaments.filter((t) => norm(t.name).startsWith(want)).length
        ? tournaments.filter((t) => norm(t.name).startsWith(want))
        : tournaments.filter((t) => norm(t.name).includes(want));
    if (named.length) return named;
    const letter = label.tournamentLabel.match(/^([A-Z])[\s-]*Finals?$/i);
    const byLetter = letter && finals[letter[1].toUpperCase().charCodeAt(0) - 65];
    if (byLetter) return [byLetter];
    return finals.filter(hasRound);
  }

  // Edition and maker words that descriptions and Match Play often disagree on.
  const FILLER = new Set(['the', 'a', 'of', 'pro', 'premium', 'le', 'limited', 'edition', 'stern', 'remake']);
  const machineWords = (name) =>
    String(name)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/'s\b/g, '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w && !FILLER.has(w));

  // Share of the shorter name's words found in the other: "Terminator 2" vs
  // "Terminator 2: Judgment Day" is 1, "Dracula" vs "Bram Stoker's Dracula" is 1.
  function machineScore(a, b) {
    if (norm(a) === norm(b)) return 2;
    const x = new Set(machineWords(a));
    const y = new Set(machineWords(b));
    const small = x.size <= y.size ? x : y;
    const big = small === x ? y : x;
    if (!small.size) return 0;
    let shared = 0;
    for (const w of small) if (big.has(w)) shared++;
    return shared / small.size;
  }

  // The single best-scoring item, or null when the best is zero or tied.
  function bestBy(items, score) {
    const scored = items.map((item) => ({ item, s: score(item) })).sort((p, q) => q.s - p.s);
    if (!scored.length || scored[0].s <= 0) return null;
    if (scored.length > 1 && scored[1].s === scored[0].s) return null;
    return scored[0].item;
  }

  function describeGame(t, game) {
    const round = t.rounds.find((r) => r.roundId === game.roundId);
    const arena = t.arenas.find((a) => a.arenaId === game.arenaId);
    const names = game.playerIds.map(
      (id) => t.players.find((p) => p.playerId === id)?.name || `#${id}`
    );
    return {
      round: round?.name || '?',
      group: (game.set || 0) + 1,
      machine: arena?.name || '?',
      players: names,
    };
  }

  function findGame(row, tournaments) {
    const { label } = row;
    if (!label) return { status: 'unmatched', note: 'No game label on this line' };

    const candidates = candidateTournaments(label, tournaments);
    if (!candidates.length) {
      return {
        status: 'unmatched',
        note: label.tournamentLabel
          ? `No tournament matching "${label.tournamentLabel}"`
          : `No round "${label.round}"`,
      };
    }

    // Every game in the named round, across the candidate tournaments.
    const games = [];
    for (const t of candidates) {
      const round = t.rounds.find((r) => norm(r.name) === norm(label.round));
      if (!round) continue;
      const keyOf = (id) => playerKey(t.players.find((p) => p.playerId === id)?.name || '');
      for (const g of t.games.filter((x) => x.roundId === round.roundId)) {
        const machine = t.arenas.find((a) => a.arenaId === g.arenaId)?.name || '';
        games.push({ t, g, machine, keys: g.playerIds.map(keyOf) });
      }
    }
    if (!games.length) return { status: 'unmatched', note: `No round "${label.round}"` };

    const wanted = label.players.map(playerKey);
    const score = (x) => machineScore(label.machine, x.machine);
    const result = (x, status, note) => ({ status, tournament: x.t, game: x.g, note });

    // Players identify the group; the machine picks among the games that group played.
    let hits = games.filter((x) => sameMembers(x.keys, wanted));
    if (hits.length > 1 && label.group) {
      const inGroup = hits.filter((x) => (x.g.set || 0) + 1 === label.group);
      if (inGroup.length) hits = inGroup;
    }
    // TDs sometimes reassign a game to another machine, so a stream label can name the old
    // one. The players still identify the game; the note shows what Match Play now lists.
    const reassigned = (x) => `Machine reassigned? Match Play lists "${x.machine}"`;
    if (hits.length === 1) {
      return score(hits[0]) > 0 ? result(hits[0], 'ready') : result(hits[0], 'ready', reassigned(hits[0]));
    }
    if (hits.length > 1) {
      const best = bestBy(hits, score);
      if (best) return result(best, 'ready');
      // matchRows settles this by elimination once the other lines have claimed their games.
      return {
        status: 'unmatched',
        tournament: hits[0].t,
        candidates: hits,
        note: `These players played ${hits.map((x) => x.machine).join(' and ')} in this round`,
        reassignedNote: reassigned,
      };
    }

    // No game has exactly these players: fall back to the machine, but never auto-select.
    const atMachine = games.filter((x) => score(x) >= 1);
    if (atMachine.length === 1) return result(atMachine[0], 'check', 'Players differ from this game');
    return { status: 'unmatched', tournament: games[0].t, note: 'No game with these players' };
  }

  // tournaments[0] is the main tournament; unprefixed lines ("Round 1 · ...") belong to it.
  function matchRows(rows, tournaments) {
    const found = rows.map((row) => findGame(row, tournaments));
    // Elimination: if every game but one that these players played this round is already
    // taken by another line, the remaining one is this line's game (usually a reassigned machine).
    const claimed = new Set(found.filter((f) => f.status === 'ready').map((f) => f.game.gameId));
    found.forEach((f, i) => {
      if (!f.candidates) return;
      const left = f.candidates.filter((x) => !claimed.has(x.g.gameId));
      if (left.length === 1) {
        found[i] = { status: 'ready', tournament: left[0].t, game: left[0].g, note: f.reassignedNote(left[0]) };
        claimed.add(left[0].g.gameId);
      }
    });

    const seen = new Set();
    return rows.map((row, i) => {
      const { candidates, reassignedNote, ...match } = found[i];
      const out = { ...row, ...match };
      if (out.game) {
        out.detail = describeGame(out.tournament, out.game);
        const videos = out.tournament.videos.filter((v) => v.gameId === out.game.gameId);
        if (videos.some((v) => v.youtubeId === row.youtubeId)) {
          out.status = 'linked';
          out.note = 'This video is already on this game';
        } else if (videos.length) {
          out.status = 'check';
          out.note = 'Game already has a different video';
          out.hasOtherVideo = true;
        } else if (seen.has(out.game.gameId)) {
          out.status = 'check';
          out.note = 'Another line matched this same game';
        }
        seen.add(out.game.gameId);
      }
      out.selected = out.status === 'ready';
      return out;
    });
  }

  const api = { parseYouTubeId, parseTime, parseLine, parseList, playerKey, matchRows, describeGame };
  root.MPV = api;
})(globalThis);
