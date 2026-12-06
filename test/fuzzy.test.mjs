import test from 'node:test';
import assert from 'node:assert/strict';
import '../lib/parse.js';

const { parseList, matchRows } = globalThis.MPV;
const ID = 'abcdefghijk';

// Made-up event shaped like a real one: Match Play's machine names differ from the
// description's, finals are named "Finals for ..." / "B-Finals for ...".
const players = [
  [1, 'Alex Anvil'], [2, 'Blair Birch'], [3, 'Casey Cobalt'], [4, 'Drew Dune'],
  [5, 'Ellis Ember'], [6, 'Finley Frost'],
].map(([playerId, name]) => ({ playerId, name }));
const arenas = [
  [10, 'Terminator 2'], [11, 'Stern Star Trek'], [12, 'Dracula'], [13, 'Theatre of Magic'],
  [14, 'Supersonic'],
].map(([arenaId, name]) => ({ arenaId, name }));
const game = (gameId, roundId, arenaId, set, playerIds) => ({ gameId, roundId, arenaId, set, index: 0, playerIds });

const main = {
  id: 100, name: 'League Night 17', videos: [], players, arenas,
  rounds: [{ roundId: 1, name: 'Round 2', index: 1 }, { roundId: 2, name: 'Round 5', index: 4 }],
  games: [
    game(1001, 1, 10, 0, [1, 2, 3, 4]),
    // One group plays two machines in the same round: only the machine tells them apart.
    game(1002, 2, 11, 0, [3, 4, 5, 6]),
    game(1003, 2, 12, 0, [4, 5, 6, 3]),
  ],
};
const aFinals = {
  id: 200, name: 'Finals for League Night 17', videos: [], players, arenas,
  rounds: [{ roundId: 3, name: 'Quarterfinals', index: 0 }, { roundId: 4, name: 'Finals', index: 1 }],
  games: [
    game(2001, 3, 13, 0, [1, 2, 3, 4]),
    game(2002, 3, 13, 1, [5, 6, 1, 2]),
    game(2003, 4, 14, 0, [1, 3, 5, 6]),
  ],
};
const bFinals = {
  id: 300, name: 'B-Finals for League Night 17', videos: [], players, arenas,
  rounds: [{ roundId: 5, name: 'Finals', index: 0 }],
  games: [game(3001, 5, 14, 0, [2, 4, 5, 6])],
};
const all = () => [main, aFinals, bFinals];
const one = (line) => matchRows(parseList(line, ID), all())[0];

test('a longer machine name still matches', () => {
  const row = one('1:05:36 Round 2 · Terminator 2: Judgment Day – Alex A., Blair B., Casey C., Drew D.');
  assert.equal(row.status, 'ready');
  assert.equal(row.game.gameId, 1001);
});

test('the machine separates games one group played in the same round', () => {
  const trek = one('3:46:22 Round 5 · Star Trek (Pro) – Casey C., Drew D., Ellis E., Finley F.');
  const drac = one("4:13:13 Round 5 · Bram Stoker's Dracula – Drew D., Ellis E., Finley F., Casey C.");
  assert.equal(trek.game.gameId, 1002);
  assert.equal(drac.game.gameId, 1003);
  assert.equal(trek.status, 'ready');
  assert.equal(drac.status, 'ready');
});

test('"A Finals" finds a tournament named "Finals for ..."', () => {
  const row = one('5:42:13 A Finals – Quarterfinals – Group 2 · Theatre of Magic – Ellis E., Finley F., Alex A., Blair B.');
  assert.equal(row.tournament.id, 200);
  assert.equal(row.game.gameId, 2002);
});

test('"B Finals" finds the second linked tournament', () => {
  const row = one('9:00:00 B Finals – Finals – Group 1 · Supersonic – Blair B., Drew D., Ellis E., Finley F.');
  assert.equal(row.tournament.id, 300);
  assert.equal(row.game.gameId, 3001);
});

test('a finals round with no prefix is found in the finals', () => {
  const row = one('5:04:41 Quarterfinals – Group 1 · Theatre of Magic – Alex A., Blair B., Casey C., Drew D.');
  assert.equal(row.tournament.id, 200);
  assert.equal(row.game.gameId, 2001);
});

test('a reassigned machine still matches its game by players, with a note', () => {
  const row = one('1:05:36 Round 2 · Medieval Madness – Alex A., Blair B., Casey C., Drew D.');
  assert.equal(row.game.gameId, 1001);
  assert.equal(row.status, 'ready');
  assert.match(row.note, /Match Play lists "Terminator 2"/);
});

test('a reassigned machine among a group\'s games is found by elimination', () => {
  const rows = matchRows(
    parseList(
      [
        '3:46:22 Round 5 · Star Trek (Pro) – Casey C., Drew D., Ellis E., Finley F.',
        '4:13:13 Round 5 · Medieval Madness – Drew D., Ellis E., Finley F., Casey C.',
      ].join('\n'),
      ID
    ),
    all()
  );
  assert.equal(rows[0].game.gameId, 1002);
  assert.equal(rows[1].game.gameId, 1003);
  assert.equal(rows[1].status, 'ready');
  assert.match(rows[1].note, /Match Play lists "Dracula"/);
});

test('with nothing to eliminate, an ambiguous line is left for a hand pick', () => {
  const row = one('4:13:13 Round 5 · Medieval Madness – Drew D., Ellis E., Finley F., Casey C.');
  assert.equal(row.status, 'unmatched');
  assert.equal(row.selected, false);
  assert.match(row.note, /Stern Star Trek and Dracula/);
});

test('players nobody matches are never auto-picked', () => {
  const row = one('1:05:36 Round 2 · Terminator 2 – Nobody X., Blair B., Casey C., Drew D.');
  assert.equal(row.status, 'check');
  assert.equal(row.selected, false);
});
