// Rubik's cube solver — my own two-phase (Kociemba) implementation, written from
// scratch for make.fun's "Build the best Rubik's Cube solver, 29 November 2026".
// Node 22, plain JavaScript (no TypeScript syntax), no dependencies, no clock:
// every search budget is a node count and every random choice comes from a
// seeded generator, so two runs write the same bytes.
//
// One run answers all 10 instances: reads MAKEFUN_INPUT_DIR/<id>/cube.txt,
// writes MAKEFUN_OUTPUT_DIR/<id>/solution.txt (defaults /input, /output).

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- cube model
// A cube is a cubie state: cp/co (8 corners), ep/eo (12 edges). Positions:
//   corners: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB
//   edges:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB, 8 FR, 9 FL, 10 BL, 11 BR
// After a move, the cubie now at position i came from position perm[i]; the
// orientation change at i is delta[i]. Facelet order is Kociemba's: U,R,F,D,L,B.

export const FACES = 'URFDLB';

// The six clockwise face turns, as cubie permutations and orientation changes.
// (The cube's own geometry: a U turn cycles URF->UFL->ULB->UBR, and so on.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

/** Compose two cubie moves: apply `a` first, then `b`. */
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

/** All 18 moves: move m is face (m/3|0), power m%3 (0 quarter, 1 half, 2 counter). */
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let acc = BASIC[f];
  MOVES.push(acc);
  acc = composeMove(acc, BASIC[f]);
  MOVES.push(acc);
  acc = composeMove(acc, BASIC[f]);
  MOVES.push(acc);
}
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
/** The inverse of move m (quarter <-> counter-quarter, half stays). */
export const invertMove = (m) => (m % 3 === 1 ? m : m + (m % 3 === 0 ? 2 : -2));
/** Whether move m is a quarter turn of any face (a 4-cycle of corners, hence an odd corner permutation). */
const PARITY_FLIP = MOVES.map((mv) => {
  let inv = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (mv.cp[i] > mv.cp[j]) inv++;
  return inv % 2;
});

// Facelet slots of each corner and edge, in the net's row-major order.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }

  /** Apply move number m in place. */
  turn(m) {
    const mv = MOVES[m];
    const cp = new Array(8);
    const co = new Array(8);
    const ep = new Array(12);
    const eo = new Array(12);
    for (let i = 0; i < 8; i++) {
      cp[i] = this.cp[mv.cp[i]];
      co[i] = (this.co[mv.cp[i]] + mv.co[i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      ep[i] = this.ep[mv.ep[i]];
      eo[i] = (this.eo[mv.ep[i]] + mv.eo[i]) % 2;
    }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }

  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  /** The 54-letter facelet string. */
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    }
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    }
    return out.join('');
  }

  /** The cube a facelet string names, or null when it names none. */
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }

  /** The inverse cube: the moves that undo this one. */
  inverse() {
    const c = new Cube();
    for (let i = 0; i < 8; i++) {
      c.cp[this.cp[i]] = i;
      c.co[this.cp[i]] = (3 - this.co[i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      c.ep[this.ep[i]] = i;
      c.eo[this.ep[i]] = this.eo[i];
    }
    return c;
  }

  /** This cube followed by `other` (apply this, then other), as a new cube. */
  then(other) {
    const c = new Cube();
    for (let i = 0; i < 8; i++) {
      c.cp[i] = this.cp[other.cp[i]];
      c.co[i] = (this.co[other.cp[i]] + other.co[i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      c.ep[i] = this.ep[other.ep[i]];
      c.eo[i] = (this.eo[other.ep[i]] + other.eo[i]) % 2;
    }
    return c;
  }
}

// ---------------------------------------------------------------- rotations
// A whole-cube rotation, as a slot permutation plus a colour rename, derived
// from 3D coordinates and verified (T(solved) is solved, T^4 is the identity,
// centres stay valid, and T commutes with moves under the rename). Rotating
// the cube changes which pair of faces is the phase-1 axis, so the same
// two-phase search explores a different part of the space. `back` maps a
// move's face in the rotated world back to the original cube's face.
const ROTATIONS = [
  { perm: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53], rename: 'URFDLB', back: 'URFDLB' },
  { perm: [11, 14, 17, 10, 13, 16, 9, 12, 15, 29, 32, 35, 28, 31, 34, 27, 30, 33, 20, 23, 26, 19, 22, 25, 18, 21, 24, 38, 41, 44, 37, 40, 43, 36, 39, 42, 2, 5, 8, 1, 4, 7, 0, 3, 6, 51, 48, 45, 52, 49, 46, 53, 50, 47], rename: 'RDFLUB', back: 'LUFRDB' },
  { perm: [18, 19, 20, 21, 22, 23, 24, 25, 26, 15, 12, 9, 16, 13, 10, 17, 14, 11, 27, 28, 29, 30, 31, 32, 33, 34, 35, 53, 52, 51, 50, 49, 48, 47, 46, 45, 38, 41, 44, 37, 40, 43, 36, 39, 42, 8, 7, 6, 5, 4, 3, 2, 1, 0], rename: 'FRDBLU', back: 'BRUFLD' },
];
/** The facelet string of the cube rotated by `rot`. */
function rotateFacelets(s, rot) {
  const t = new Array(54);
  for (let i = 0; i < 54; i++) t[rot.perm[i]] = rot.rename[FACES.indexOf(s[i])];
  return t.join('');
}
/** Map moves solved in the rotated world back to the original cube. */
function mapMovesBack(moves, rot) {
  return moves.map((m) => FACES.indexOf(rot.back[(m / 3) | 0]) * 3 + (m % 3));
}

// ---------------------------------------------------------------- coordinates
// Kociemba's coordinates, in my own encodings. A "combination" is the sorted
// slot list of a cubie subset, numbered by the combinadic sum C(p_j, j+1);
// a "permutation" is the order of the subset's values in slot order, numbered
// by the factorial number system. A coordinate is combo * (k!) + perm.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s = (s * (n - i)) / (i + 1); }
  return s;
}
/** Combination index of the sorted slot list `pos` (k of n), forward: the
 *  first k slots number 0. */
function comboIndex(pos) {
  let v = 0;
  for (let j = 0; j < pos.length; j++) v += cnk(pos[j], j + 1);
  return v;
}
/** The sorted slot list of forward combination index `v` (k of n). */
function comboSlots(v, k, n) {
  const pos = new Array(k);
  let x = k;
  for (let j = k - 1; j >= 0; j--) {
    let p = n - 1;
    while (cnk(p, x) > v) p--;
    pos[j] = p;
    v -= cnk(p, x);
    x--;
  }
  return pos;
}
/** Combination index of the sorted slot list `pos` (k of n), backward: the
 *  last k slots number 0 (for a subset whose home is the last slots). */
function comboIndexBwd(pos, n) {
  const k = pos.length;
  let v = 0;
  for (let j = 0; j < k; j++) v += cnk(n - 1 - pos[j], k - j);
  return v;
}
/** The sorted slot list of backward combination index `v` (k of n): the
 *  backward index of a list is the forward index of its reversed slots. */
function comboSlotsBwd(v, k, n) {
  const q = comboSlots(v, k, n);
  const pos = new Array(k);
  for (let j = 0; j < k; j++) pos[j] = n - 1 - q[k - 1 - j];
  return pos;
}
/** Factorial index of the value order `seq` (a permutation of 0..k-1). */
function permIndex(seq) {
  const k = seq.length;
  let v = 0;
  for (let j = 0; j < k; j++) {
    let c = 0;
    for (let t = j + 1; t < k; t++) if (seq[t] < seq[j]) c++;
    v += c * FACT[k - 1 - j];
  }
  return v;
}
/** The value order of factorial index `v` (a permutation of 0..k-1). */
function permSeq(v, k) {
  const avail = Array.from({ length: k }, (_, i) => i);
  const seq = new Array(k);
  for (let j = 0; j < k; j++) {
    const f = FACT[k - 1 - j];
    const d = (v / f) | 0;
    v -= d * f;
    seq[j] = avail.splice(d, 1)[0];
  }
  return seq;
}

// twist: base-3 number of the first seven corner orientations.
export const twistGet = (c) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
};
export const twistSet = (c, v) => {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; sum += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
};
// flip: base-2 number of the first eleven edge orientations.
export const flipGet = (c) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
};
export const flipSet = (c, v) => {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; sum += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = (2 - (sum % 2)) % 2;
};
// A permutation coordinate over a cubie subset: `lo..hi` are the cubie values,
// `slots` the number of positions they may occupy (corners: 8, edges: 12, or 8
// for the U/D slots only). get/set work on the named array ('cp' or 'ep').
function permCoordGet(c, name, lo, hi, slots, backward = false) {
  const arr = c[name];
  const pos = [];
  const seq = [];
  for (let i = 0; i < slots; i++) {
    if (arr[i] >= lo && arr[i] <= hi) { pos.push(i); seq.push(arr[i] - lo); }
  }
  if (pos.length !== hi - lo + 1) return -1; // a subset cubie sits outside `slots`
  const combo = backward ? comboIndexBwd(pos, slots) : comboIndex(pos);
  return combo * FACT[hi - lo + 1] + permIndex(seq);
}
function permCoordSet(c, name, lo, hi, slots, v, backward = false) {
  const k = hi - lo + 1;
  const perm = v % FACT[k];
  const combo = (v / FACT[k]) | 0;
  const pos = backward ? comboSlotsBwd(combo, k, slots) : comboSlots(combo, k, slots);
  const seq = permSeq(perm, k);
  const n = name === 'cp' ? 8 : 12;
  const others = [];
  for (let i = 0; i < n; i++) if (i < lo || i > hi) others.push(i);
  const out = new Array(n);
  let o = 0;
  for (let i = 0; i < n; i++) {
    if (i < slots && pos.includes(i)) out[i] = lo + seq[pos.indexOf(i)];
    else out[i] = others[o++];
  }
  c[name] = out;
}

export const FRtoBRGet = (c) => permCoordGet(c, 'ep', 8, 11, 12, true);
export const FRtoBRSet = (c, v) => permCoordSet(c, 'ep', 8, 11, 12, v, true);
export const URFtoDLFGet = (c) => permCoordGet(c, 'cp', 0, 5, 8);
export const URFtoDLFSet = (c, v) => permCoordSet(c, 'cp', 0, 5, 8, v);
export const URtoDFGet = (c) => permCoordGet(c, 'ep', 0, 5, 8);
export const URtoDFSet = (c, v) => permCoordSet(c, 'ep', 0, 5, 8, v);
export const URtoULGet = (c) => permCoordGet(c, 'ep', 0, 2, 12);
export const URtoULSet = (c, v) => permCoordSet(c, 'ep', 0, 2, 12, v);
export const UBtoDFGet = (c) => permCoordGet(c, 'ep', 3, 5, 12);
export const UBtoDFSet = (c, v) => permCoordSet(c, 'ep', 3, 5, 12, v);

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE = 495;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;

// ---------------------------------------------------------------- move tables
// For each coordinate, the value after each of the 18 moves, found by setting
// the coordinate on a cube, turning it, and reading the coordinate back.

function buildMoveTable(size, set, get, moves) {
  const table = new Int32Array(size * 18).fill(-1);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    set(cube, i);
    for (const m of moves) {
      const before = cube.clone();
      cube.turn(m);
      table[i * 18 + m] = get(cube);
      cube.cp = before.cp; cube.co = before.co; cube.ep = before.ep; cube.eo = before.eo;
    }
  }
  return table;
}

const ALL18 = Array.from({ length: 18 }, (_, i) => i);
/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
export const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

let T = null;
export function initMoveTables() {
  if (T) return T;
  const t = {};
  t.twist = buildMoveTable(N_TWIST, twistSet, twistGet, ALL18);
  t.flip = buildMoveTable(N_FLIP, flipSet, flipGet, ALL18);
  t.frtobr = buildMoveTable(N_FRtoBR, FRtoBRSet, FRtoBRGet, ALL18);
  t.urftodlf = buildMoveTable(N_URFtoDLF, URFtoDLFSet, URFtoDLFGet, ALL18);
  // URtoDF is only meaningful inside phase 2 (edges 0..5 stay in the U/D
  // slots); build it for phase-2 moves only, -1 elsewhere.
  t.urtodf = buildMoveTable(N_URtoDF, URtoDFSet, URtoDFGet, MOVES2);
  t.urtoul = buildMoveTable(N_URtoUL, URtoULSet, URtoULGet, ALL18);
  t.ubtodef = buildMoveTable(N_UBtoDF, UBtoDFSet, UBtoDFGet, ALL18);
  // Slice transition: which 4 slots hold the middle-slice edges after a move.
  // It depends only on the slice, never on the permutation inside it.
  t.slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) t.slice[s * 18 + m] = ((t.frtobr[(s * 24) * 18 + m] / 24) | 0);
  }
  // Merge: URtoUL x UBtoDF -> URtoDF, for the phase-2 start state. Place
  // edges 0..2 by x and 3..5 by y; the pair is usable only when no slot is
  // claimed twice and all six sit in the U/D slots (0..7).
  t.merge = new Int32Array(336 * 336).fill(-1);
  {
    const c = new Cube();
    for (let x = 0; x < 336; x++) {
      const px = comboSlots((x / 6) | 0, 3, 12);
      const sx = permSeq(x % 6, 3);
      for (let y = 0; y < 336; y++) {
        const py = comboSlots((y / 6) | 0, 3, 12);
        const sy = permSeq(y % 6, 3);
        const ep = new Array(12).fill(-1);
        let ok = true;
        for (let j = 0; j < 3; j++) {
          if (ep[px[j]] !== -1) { ok = false; break; }
          ep[px[j]] = sx[j];
          if (ep[py[j]] !== -1) { ok = false; break; }
          ep[py[j]] = 3 + sy[j];
        }
        // No slot guard is needed here: x and y are below 336, so their
        // combination parts are below 56, and comboSlots(v, 3, 12) for
        // v < 56 = C(8, 3) only ever yields slots 0..7 — the U/D slots —
        // so no edge 0..5 can land in slots 8..11.
        if (!ok) continue;
        let r = 6;
        for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = r++;
        c.ep = ep;
        t.merge[x * 336 + y] = URtoDFGet(c);
      }
    }
  }
  T = t;
  return t;
}

// ---------------------------------------------------------------- pruning tables
// Breadth-first distances from the solved coordinate, over the combined
// coordinates. Phase 1: (twist, slice) and (flip, slice); phase 2:
// (URFtoDLF, slice, parity) and (URtoDF, slice, parity) under phase-2 moves.

function bfsPruning(size, moves, next) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  let done = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = dist[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (j < 0 || dist[j] !== 255) continue;
      dist[j] = d;
      queue[tail++] = j;
      if (++done === size) return dist;
    }
  }
  return dist;
}

let P = null;
export function initPruning() {
  if (P) return P;
  const t = initMoveTables();
  const p = {};
  p.sliceTwist = bfsPruning(N_SLICE * N_TWIST, ALL18, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return t.twist[twist * 18 + m] * N_SLICE + t.slice[slice * 18 + m];
  });
  p.sliceFlip = bfsPruning(N_SLICE * N_FLIP, ALL18, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return t.flip[flip * 18 + m] * N_SLICE + t.slice[slice * 18 + m];
  });
  // Phase 2's "slice" is the permutation of the middle-slice edges (0..23):
  // inside phase 2 the slice combination is always 0, so the FRtoBR
  // coordinate is just its permutation part, tracked by the FRtoBR table.
  const phase2 = (coordTable) => bfsPruning(24 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const perm = ((i / 2) | 0) % 24;
    const coord = (i / 48) | 0;
    return (coordTable[coord * 18 + m] * 24 + t.frtobr[perm * 18 + m]) * 2 + (parity ^ PARITY_FLIP[m]);
  });
  p.sliceURFtoDLFParity = phase2(t.urftodlf);
  p.sliceURtoDFParity = phase2(t.urtodf);
  P = p;
  return p;
}

// ---------------------------------------------------------------- search
// Iterative-deepening two-phase search. Phase 1 walks to the subgroup
// <U, D, R2, F2, L2, B2>; every phase-1 solution is completed by a phase-2
// search, shortest first. The search stops when its node budget is spent —
// a fixed count, never the clock — so two runs take the same path.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The allowed next moves after a move of face `last` (6 = none yet):
 *  no face twice running; opposite faces only in the order U D, R L, F B. */
function allowedMoves(moves, last) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return out;
}

const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

export class Searcher {
  constructor() {
    this.t = initMoveTables();
    this.p = initPruning();
    this.path = new Int8Array(64);
    this.nodes = 0;
    this.budget = 0;
    this.best = null;
    this.bestLen = 30;
    this.stop = false;
    this.next1 = null; // allowed phase-1 moves by last face, this attempt
    this.next2 = null; // allowed phase-2 moves by last face, this attempt
  }

  dist1(flip, twist, slice) {
    const a = this.p.sliceFlip[flip * N_SLICE + slice];
    const b = this.p.sliceTwist[twist * N_SLICE + slice];
    return a > b ? a : b;
  }
  dist2(urtodf, urftodlf, perm, parity) {
    const a = this.p.sliceURtoDFParity[(urtodf * 24 + perm) * 2 + parity];
    const b = this.p.sliceURFtoDLFParity[(urftodlf * 24 + perm) * 2 + parity];
    return a > b ? a : b;
  }

  phase2(depth, togo, urtodf, urftodlf, perm, parity, last) {
    if (++this.nodes > this.budget) { this.stop = true; return false; }
    const d = this.dist2(urtodf, urftodlf, perm, parity);
    if (togo === 0) return d === 0;
    if (d > togo) return false;
    const t = this.t;
    const next = this.next2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      this.path[depth] = m;
      if (this.phase2(depth + 1, togo - 1,
        t.urtodf[urtodf * 18 + m], t.urftodlf[urftodlf * 18 + m],
        t.frtobr[perm * 18 + m], parity ^ PARITY_FLIP[m], (m / 3) | 0)) return true;
      if (this.stop) return false;
    }
    return false;
  }

  startPhase2(d1, s) {
    const t = this.t;
    let urftodlf = s.urftodlf0;
    let frtobr = s.frtobr0;
    let parity = s.parity0;
    let urtoul = s.urtoul0;
    let ubtodf = s.ubtodef0;
    for (let i = 0; i < d1; i++) {
      const m = this.path[i];
      urftodlf = t.urftodlf[urftodlf * 18 + m];
      frtobr = t.frtobr[frtobr * 18 + m];
      parity ^= PARITY_FLIP[m];
      urtoul = t.urtoul[urtoul * 18 + m];
      ubtodf = t.ubtodef[ubtodf * 18 + m];
    }
    const urtodf = t.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const perm = frtobr % 24;
    const last = d1 === 0 ? 6 : (this.path[d1 - 1] / 3) | 0;
    const d2min = this.dist2(urtodf, urftodlf, perm, parity);
    for (let d2 = d2min; d1 + d2 < this.bestLen; d2++) {
      if (this.phase2(d1, d2, urtodf, urftodlf, perm, parity, last)) {
        this.best = Array.from(this.path.subarray(0, d1 + d2));
        this.bestLen = d1 + d2;
        return;
      }
      if (this.stop) return;
    }
  }

  phase1(depth, togo, flip, twist, slice, last, s) {
    if (++this.nodes > this.budget) { this.stop = true; return; }
    if (togo === 0) {
      if (this.dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[this.path[depth - 1]])) {
        this.startPhase2(depth, s);
      }
      return;
    }
    if (this.dist1(flip, twist, slice) > togo) return;
    const t = this.t;
    const next = this.next1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      this.path[depth] = m;
      this.phase1(depth + 1, togo - 1,
        t.flip[flip * 18 + m], t.twist[twist * 18 + m],
        t.slice[slice * 18 + m], (m / 3) | 0, s);
      if (this.stop) return;
    }
  }

  /** Search `cube` within `nodes` nodes, keeping the shortest solution found.
   *  `order` is the move-try order for this attempt (a permutation of 0..17). */
  search(cube, nodes, order) {
    this.nodes = 0;
    this.budget = nodes;
    this.stop = false;
    this.next1 = Array.from({ length: 7 }, (_, last) => allowedMoves(order, last));
    const order2 = order.filter((m) => IN_MOVES2[m]);
    this.next2 = Array.from({ length: 7 }, (_, last) => allowedMoves(order2, last));
    const flip0 = flipGet(cube);
    const twist0 = twistGet(cube);
    const frtobr0 = FRtoBRGet(cube);
    const slice0 = (frtobr0 / 24) | 0;
    const s = {
      urftodlf0: URFtoDLFGet(cube),
      frtobr0,
      parity0: cornerParity(cube),
      urtoul0: URtoULGet(cube),
      ubtodef0: UBtoDFGet(cube),
    };
    // No precomputed cap: bestLen drops as phase 1 / phase 2 find shorter
    // solutions, and a phase-1 depth at or above the current best can never
    // improve it (d1 + d2 >= d1 >= bestLen), so re-check it every round.
    for (let d1 = 0; d1 < this.bestLen && d1 <= D1_MAX && !this.stop; d1++) {
      this.phase1(0, d1, flip0, twist0, slice0, 6, s);
    }
    return this.best;
  }
}

function cornerParity(cube) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
}


// ---------------------------------------------------------------- shortening
/** Merge adjacent same-face moves (U U -> U2, U U' -> cancel, ...). */
export function reduceMoves(moves) {
  const out = [];
  for (const m of moves) {
    const top = out[out.length - 1];
    if (top !== undefined && (top / 3 | 0) === (m / 3 | 0)) {
      const p = ((top % 3) + 1 + (m % 3) + 1) % 4; // powers: quarter=1, half=2, counter=3
      out.pop();
      if (p === 1) out.push(((m / 3) | 0) * 3 + 0);
      else if (p === 2) out.push(((m / 3) | 0) * 3 + 1);
      else if (p === 3) out.push(((m / 3) | 0) * 3 + 2);
      // p === 0: the two moves cancel entirely
    } else {
      out.push(m);
    }
  }
  return out;
}

/** Try to shorten a solution by re-solving windows of k moves with a shorter
 *  equivalent (two-phase, maxLength k-1). Returns the shortened move list. */
export function shorten(cube, moves, searcher, rng, nodesPerWindow) {
  let cur = reduceMoves(moves);
  for (let round = 0; round < 3; round++) {
    let improved = false;
    for (let k = 6; k >= 3 && !improved; k--) {
      for (let i = 0; i + k <= cur.length; i++) {
        const A = cube.clone().apply(cur.slice(0, i));
        const B = cube.clone().apply(cur.slice(0, i + k));
        const D = A.inverse().then(B);
        searcher.best = null;
        searcher.bestLen = k;
        searcher.search(D.inverse(), nodesPerWindow, shuffledOrder(rng));
        if (searcher.best && searcher.best.length < k) {
          const candidate = reduceMoves(cur.slice(0, i).concat(searcher.best, cur.slice(i + k)));
          if (candidate.length < cur.length && cube.clone().apply(candidate).isSolved()) {
            cur = candidate;
            improved = true;
            break;
          }
        }
      }
    }
    if (!improved) break;
  }
  return cur;
}

// ---------------------------------------------------------------- driver
// Fixed budgets, in search nodes — never wall-clock time, so two runs take
// the same path and write the same bytes.

const NODES_PER_CUBE = 60000000;
const USE_INVERSE = true;
const D1_MAX = 22;
const ORDERS_PER_ROTATION = 1;

export function shuffledOrder(rng) {
  const order = Array.from({ length: 18 }, (_, i) => i);
  for (let i = 17; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
  }
  return order;
}

/** The inverse of a move sequence: reversed, each move inverted. */
function invertSequence(moves) {
  return moves.slice().reverse().map(invertMove);
}

/** Solve one cube: try each whole-cube rotation (a different phase-1 axis),
 *  and the inverse cube, each with its own seeded move order, keeping the
 *  shortest solution found. Returns the move list, or null when nothing fits. */
export function solveCube(cube, cubeIndex, nodesPerCube = NODES_PER_CUBE) {
  const searcher = new Searcher();
  const attempts = [];
  for (let a = 0; a < ROTATIONS.length; a++) {
    const rot = ROTATIONS[a];
    const rc = Cube.fromFacelets(rotateFacelets(cube.toFacelets(), rot));
    for (let o = 0; o < ORDERS_PER_ROTATION; o++) {
      attempts.push({ cube: rc, mapBack: (mv) => mapMovesBack(mv, rot), orderSeed: o });
      if (USE_INVERSE) {
        attempts.push({ cube: rc.inverse(), mapBack: (mv) => mapMovesBack(invertSequence(mv), rot), orderSeed: o });
      }
    }
  }
  const perAttempt = Math.floor(nodesPerCube / attempts.length);
  let bestMoves = null;
  let bestLen = 30;
  for (let a = 0; a < attempts.length; a++) {
    const rng = mulberry32((0x9E3779B9 ^ Math.imul(cubeIndex + 1, 2654435761) ^ Math.imul(a + 1, 40503) ^ Math.imul(attempts[a].orderSeed + 1, 97)) >>> 0);
    searcher.search(attempts[a].cube, perAttempt, shuffledOrder(rng));
    if (searcher.best && searcher.bestLen < bestLen) {
      bestLen = searcher.bestLen;
      bestMoves = attempts[a].mapBack(searcher.best);
    }
    if (bestLen <= 14) break; // cannot do much better than par; save nodes
  }
  if (bestMoves !== null && bestLen > 14) {
    const rngS = mulberry32((0x51ED270B ^ Math.imul(cubeIndex + 1, 2246822519)) >>> 0);
    const short = shorten(cube, bestMoves, searcher, rngS, 100000);
    if (short.length < bestMoves.length) {
      bestMoves = short;
    }
  }
  return bestMoves;
}

// ---------------------------------------------------------------- main

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initMoveTables();
  initPruning();
  // Only directories holding a cube.txt are cubes; stray files in the input
  // directory (a README, a manifest, .DS_Store) are skipped, not fatal.
  const ids = readdirSync(I, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(I, d.name, 'cube.txt')))
    .map((d) => d.name)
    .sort();
  ids.forEach((id, idx) => {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = Cube.fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube, idx);
    if (moves === null) throw new Error(`no solution found for ${id}`);
    if (!cube.clone().apply(moves).isSolved()) throw new Error(`solution does not solve ${id}`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  });
}

// Compare canonical paths: argv[1] may be a symlink (common in grading
// containers), in which case a plain string comparison silently skips main().
if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))) main();
