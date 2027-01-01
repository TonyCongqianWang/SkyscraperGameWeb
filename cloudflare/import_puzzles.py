#!/usr/bin/env python3
"""Export an SQL seed from v1 curated JSON or a private v3 SQLite or v2 JSONL.gz bank.
Never commit the generated SQL or private input bank. Uniqueness is inherited
from the source curated bank; this script checks the canonical solution itself.
"""
import argparse
from collections import Counter
import gzip
from itertools import islice
import json
import random
import re
from pathlib import Path

BASE_LEVELS = ("very_easy", "easy", "medium", "hard", "very_hard", "extreme")
V1_LEVELS = BASE_LEVELS + ("extreme_plus", "extreme_plus_plus")
V2_LEVELS = BASE_LEVELS + tuple(f"extreme_{i}plus" for i in range(1, 6))
V2_ID = re.compile(r"v2:[0-9a-f]{32}")

def visible(line):
    top = count = 0
    for v in line:
        if v > top:
            top, count = v, count + 1
    return count

def record(p, n, level, version):
    clues, givens, sol = (p[k] for k in ("clues","givens","canonical_solution"))
    for values, length, low in ((clues,4*n,0),(givens,n*n,0),(sol,n*n,1)):
        if len(values) != length or any(type(v) is not int or not low <= v <= n for v in values):
            raise ValueError("Invalid puzzle dimensions or values")
    if any(v and v != sol[i] for i,v in enumerate(givens)):
        raise ValueError("Given does not match solution")
    rows = [sol[i*n:(i+1)*n] for i in range(n)]
    cols = list(zip(*rows))
    if any(len(set(line)) != n for line in rows + cols):
        raise ValueError("Invalid Latin square")
    lines = cols + [line[::-1] for line in cols] + rows + [line[::-1] for line in rows]
    if any(c and visible(line) != c for c,line in zip(clues,lines)):
        raise ValueError("Clue does not match solution")
    if not isinstance(p["id"],str) or not p["id"] or "\x00" in p["id"]:
        raise ValueError("Invalid ID")
    return (f"{version}:{n}:{level}:{p['id']}", n, level,
            *("".join(map(str,v)) for v in (clues,givens,sol)))

def quote(v):
    if isinstance(v, bytes):
        return "X'" + v.hex() + "'"
    return str(v) if type(v) is int else "'" + v.replace("'","''") + "'"

def pack_puzzle(clues, givens, solution):
    digits = clues + solution
    digits += "0" * (len(digits) % 2)
    padding = -len(givens) % 8
    mask = int("".join("0" if digit == "0" else "1" for digit in givens), 2)
    return bytes.fromhex(digits) + (mask << padding).to_bytes((len(givens) + 7) // 8, "big")

def v1_sample(directory, limit, rng):
    for path in sorted(directory.glob("size_*.json")):
        with path.open(encoding="utf-8") as source:
            if source.read(42).startswith("version https://git-lfs.github.com/spec/"):
                raise ValueError(f"{path} is a Git LFS pointer. Stage the released puzzle bank and retry.")
            source.seek(0)
            bank = json.load(source)
        n = bank["size"]
        if type(n) is not int or n not in range(4,10) or bank.get("schema_version") != 1:
            raise ValueError(f"Invalid bank: {path}")
        version = bank.get("curated_version","v1")
        for level in V1_LEVELS:
            pool = bank["difficulties"].get(level,[])
            for puzzle in rng.sample(pool, min(len(pool), limit)):
                try:
                    yield record(puzzle, n, level, version)
                except (KeyError, TypeError, ValueError) as error:
                    raise ValueError(f"{path}: {level}: {puzzle.get('id', '(missing ID)')}: {error}") from error

def v2_puzzles(path):
    with gzip.open(path, "rt", encoding="utf-8") as source:
        for line_number, line in enumerate(source, 1):
            puzzle = json.loads(line)
            size, level = puzzle["size"], puzzle["difficulty"]
            if type(size) is not int or size not in range(4, 10) or level not in V2_LEVELS:
                raise ValueError(f"{path}:{line_number}: invalid v2 category")
            yield puzzle

def v2_sample(puzzles, limit, rng):
    # Reservoir sampling keeps the sample uniform within each category.
    samples = {}
    seen = Counter()
    for puzzle in puzzles:
        category = puzzle["size"], puzzle["difficulty"]
        pool = samples.setdefault(category, [])
        seen[category] += 1
        if len(pool) < limit:
            pool.append(puzzle)
        else:
            index = rng.randrange(seen[category])
            if index < limit:
                pool[index] = puzzle
    for pool in samples.values():
        yield from pool

def v2_records(puzzles):
    slots = Counter()
    ids = set()
    for puzzle in puzzles:
        size, level, puzzle_id = puzzle["size"], puzzle["difficulty"], puzzle["id"]
        if not isinstance(puzzle_id, str) or not V2_ID.fullmatch(puzzle_id) or puzzle_id in ids:
            raise ValueError(f"Invalid or duplicate v2 puzzle ID: {puzzle_id}")
        ids.add(puzzle_id)
        slots[size, level] += 1
        _, _, _, clues, givens, solution = record(puzzle, size, level, "v2")
        yield (size, level, slots[size, level], bytes.fromhex(puzzle_id[3:]),
               pack_puzzle(clues, givens, solution))

def v3_records(path, limit):
    # Use the solver's read-only decoder for both packed squares and masks.
    from skyscraper_tools.puzzle_bank.database import PuzzleBank

    with PuzzleBank(path) as bank:
        if bank.meta.get("bank_version") != "v3" or bank.meta.get("split") != "multiplayer":
            raise ValueError("Expected the private v3 multiplayer split")
        for size in bank.sizes:
            slots = Counter()
            refs = bank.refs(size)
            for start in range(0, len(refs), 10000):
                batch, ratings = bank.materialize(refs[start:start + 10000])
                for i, index in enumerate(ratings["level"]):
                    level = bank.levels[index]
                    if limit and slots[level] >= limit:
                        continue
                    puzzle = {"id": str(start + i), "clues": batch.clues[i].tolist(),
                              "givens": batch.givens[i].tolist(),
                              "canonical_solution": batch.solution[i].tolist()}
                    *_, clues, givens, solution = record(puzzle, size, level, "v3")
                    slots[level] += 1
                    yield size, level, slots[level], pack_puzzle(clues, givens, solution)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bank", type=Path, help="Staged v1 directory or private v3 SQLite or v2 multiplayer.jsonl.gz")
    parser.add_argument("--output", type=Path, required=True)
    sample = parser.add_mutually_exclusive_group()
    sample.add_argument("--per-category", type=int, default=100)
    sample.add_argument("--all", action="store_true", help="Export the entire private bank")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    if args.per_category < 1:
        parser.error("--per-category must be positive")
    rng = random.Random(args.seed)
    if args.bank.is_dir():
        if args.all:
            parser.error("--all requires a private v3 SQLite or v2 JSONL.gz file")
        insert = "INSERT INTO puzzles(id,size,difficulty,clues,givens,solution) VALUES"
        conflict = "\nON CONFLICT(id) DO NOTHING"
        records = list(v1_sample(args.bank, args.per_category, rng))
        if len({r[0] for r in records}) != len(records):
            raise ValueError("Duplicate puzzle IDs")
    elif args.bank.is_file() and args.bank.suffix == ".sqlite":
        insert = "INSERT INTO puzzles_v3(size,difficulty,slot,payload) VALUES"
        conflict = ""
        records = v3_records(args.bank, None if args.all else args.per_category)
    elif args.bank.is_file() and args.bank.name.endswith(".jsonl.gz"):
        insert = "INSERT INTO puzzles_v2(size,difficulty,slot,id,payload) VALUES"
        conflict = ""
        puzzles = v2_puzzles(args.bank)
        records = v2_records(puzzles if args.all else v2_sample(puzzles, args.per_category, rng))
    else:
        parser.error("Expected a staged v1 directory or private v3 SQLite or v2 JSONL.gz file")
    args.output.parent.mkdir(parents=True,exist_ok=True)
    partial = args.output.with_name(args.output.name + ".partial")
    count = 0
    records = iter(records)
    try:
        with partial.open("w", encoding="utf-8") as f:
            while batch := list(islice(records, 100)):
                rows = ",\n".join("(" + ",".join(map(quote, row)) + ")" for row in batch)
                f.write(f"{insert}\n{rows}{conflict};\n")
                count += len(batch)
        if not count:
            raise ValueError(f"No puzzles found in {args.bank}")
        partial.replace(args.output)
    finally:
        partial.unlink(missing_ok=True)
    print(f"Exported {count} puzzles to {args.output}")

if __name__ == "__main__":
    main()
