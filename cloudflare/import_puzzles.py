#!/usr/bin/env python3
"""Export an SQL seed from v1 curated JSON or a private v2 JSONL.gz bank.
Never commit the generated SQL or private input bank. Uniqueness is inherited
from the source curated bank; this script checks the canonical solution itself.
"""
import argparse
import gzip
import json
import random
from pathlib import Path

BASE_LEVELS = ("very_easy", "easy", "medium", "hard", "very_hard", "extreme")
V1_LEVELS = BASE_LEVELS + ("extreme_plus", "extreme_plus_plus")
V2_LEVELS = BASE_LEVELS + tuple(f"extreme_{i}plus" for i in range(1, 6))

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
    return str(v) if type(v) is int else "'" + v.replace("'","''") + "'"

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

def v2_sample(path, limit, rng):
    # Reservoir sampling keeps each category uniform without buffering the full bank.
    samples = {}
    seen = {}
    with gzip.open(path, "rt", encoding="utf-8") as source:
        for line_number, line in enumerate(source, 1):
            puzzle = json.loads(line)
            size, level = puzzle["size"], puzzle["difficulty"]
            if type(size) is not int or size not in range(4, 10) or level not in V2_LEVELS:
                raise ValueError(f"{path}:{line_number}: invalid v2 category")
            category = size, level
            pool = samples.setdefault(category, [])
            count = seen[category] = seen.get(category, 0) + 1
            if len(pool) < limit:
                pool.append(puzzle)
            else:
                index = rng.randrange(count)
                if index < limit:
                    pool[index] = puzzle
    for (size, level), pool in sorted(samples.items()):
        for puzzle in pool:
            yield record(puzzle, size, level, "v2")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bank", type=Path, help="Staged v1 directory or private v2 multiplayer.jsonl.gz")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--per-category", type=int, default=100)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    if args.per_category < 1:
        parser.error("--per-category must be positive")
    rng = random.Random(args.seed)
    if args.bank.is_dir():
        table = "puzzles"
        records = list(v1_sample(args.bank, args.per_category, rng))
    elif args.bank.is_file() and args.bank.name.endswith(".jsonl.gz"):
        table = "puzzles_v2"
        records = list(v2_sample(args.bank, args.per_category, rng))
    else:
        parser.error("Expected a staged v1 directory or private v2 JSONL.gz file")
    if not records:
        raise ValueError(f"No puzzles found in {args.bank}")
    if len({r[0] for r in records}) != len(records):
        raise ValueError("Duplicate puzzle IDs")
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("w",encoding="utf-8") as f:
        for i in range(0,len(records),100):
            rows = ",\n".join("("+",".join(map(quote,r))+")" for r in records[i:i+100])
            f.write(f"INSERT INTO {table}(id,size,difficulty,clues,givens,solution) VALUES\n"
                    + rows + "\nON CONFLICT(id) DO NOTHING;\n")
    print(f"Exported {len(records)} puzzles to {args.output}")

if __name__ == "__main__":
    main()
