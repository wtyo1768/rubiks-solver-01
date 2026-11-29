# Rubik's Cube Solver

A fast, deterministic two-phase (Kociemba-style) solver for the 3×3×3 Rubik's Cube, written in plain JavaScript that runs as `main.ts` under Node 22 type-stripping. It solves all 10 competition instances in one run, well inside the 60-second limit.

## How it works

1. **Cube model** — Cubie state (corners + edges) with coordinates for orientation and permutation: twist (3⁷), flip (2¹¹), and the slice-edge combinations (FRtoBR, URFtoDLF, URtoDF, URtoUL, UBtoDF).
2. **Pruning tables** — Breadth-first tables for phase 1 (slice × twist, slice × flip) and phase 2 (corner/edge coordinates × permutation × parity), built once at startup.
3. **Two-phase search** — Iterative-deepening phase 1 into the subgroup ⟨U, D, R2, F2, L2, B2⟩, completed by a shortest-first phase-2 IDA* search. The best solution found is kept and used as a bound for later attempts.
4. **Six attempts per cube** — Three whole-cube rotations (different phase-1 axes: U/D, R/L, F/B) × {cube, inverse cube}, each with a seeded move ordering. A shared best-length bound means later attempts only keep searching while they can still improve the best solution found.
5. **Shortening pass** — Each window of 3–6 moves in the best solution is re-solved as a subproblem; a shorter equivalent is spliced in when one exists.

## Determinism

Every choice is driven by **node counts, never the clock**. The per-cube budget is a fixed number of search nodes (60,000,000), and all move-order shuffles use a seeded RNG (`mulberry32`). The shortening pass spends at most 100,000 nodes per window it re-solves. Two runs on the same input write byte-identical solution files. No `Date.now()`, no randomness from the environment.

## Usage

```bash
# Competition layout (default): /input/<id>/cube.txt -> /output/<id>/solution.txt
node main.ts

# Local runs:
MAKEFUN_INPUT_DIR=./practice/input MAKEFUN_OUTPUT_DIR=./out node main.ts
```

Each `solution.txt` holds the move sequence (space-separated, half-turn metric, e.g. `R U' F2 D`) followed by a newline. Every solution is verified to solve its cube before it is written.

## Results (practice set)

| Cube | Moves | Par | Points |
|------|------:|----:|-------:|
| i001 | 16 | 14 | 812,500 |
| i002 | 17 | 15 | 822,837 |
| i003 | 16 | 14 | 812,500 |
| i004 | 20 | 14 | 592,000 |
| i005 | 17 | 16 | 908,651 |
| i006 | 19 | 14 | 634,349 |
| i007 | 20 | 14 | 592,000 |
| i008 | 19 | 15 | 698,615 |
| i009 | 20 | 16 | 712,000 |
| i010 | 17 | 15 | 822,837 |

**Total: 740,829** — the 10-cube mean score (1000 × mean per-cube points; baseline two-phase 1.0.0 scores 564,967 on the same set). Wall time ≈ 25–28 s for all 10 cubes (measured 24.8 s and 28.4 s after the robustness fixes, on this machine); two runs produce byte-identical output.

## Files

- `main.ts` — the whole solver (single file, no dependencies, nothing to install)
- `README.md` — this file
- `LICENSE` — MIT

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty, $175 in USDC.
