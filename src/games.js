// teepick games and their round timing. A round is identified by (game, slot):
//   draws_at  = slot * cycle_sec * 1000            (Unix ms, so slots line up with UTC days)
//   opens_at  = draws_at - cycle_sec * 1000
//   closes_at = draws_at - close_before_sec * 1000 (picks close here)
// The engine opens a slot only between opens_at and closes_at, and reveals its seed only at or after draws_at.
'use strict';
const GAMES = {
  ball:   { cycle_sec: 300, close_before_sec: 10 },
  speedball:  { cycle_sec: 180, close_before_sec: 10 },
  studioball: { cycle_sec: 600, close_before_sec: 10 },
  ladder: { cycle_sec: 300, close_before_sec: 10 },
  number: { cycle_sec: 300, close_before_sec: 10 },
  race:   { cycle_sec: 300, close_before_sec: 10 },
  wheel:  { cycle_sec: 180, close_before_sec: 10 },
  crash:  { cycle_sec: 60,  close_before_sec: 10 }
};
module.exports = { GAMES };
