#!/usr/bin/env python3
"""Export a small private SQL seed from hydrated SkyscraperSolver curated JSON.
Never commit the generated SQL or private input bank. Uniqueness is inherited
from the source curated bank; this script checks the canonical solution itself.
"""
import argparse
import json
import random
from pathlib import Path

LEVELS = ("very_easy","easy","medium","hard","very_hard","extreme","extreme_plus","extreme_plus_plus")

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

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bank",type=Path,help="Directory containing hydrated size_N.json curated files")
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--per-category",type=int,default=100)
    parser.add_argument("--seed",type=int,default=42)
    args = parser.parse_args()
    if args.per_category < 1:
        parser.error("--per-category must be positive")
    rng = random.Random(args.seed)
    records = []
    for path in sorted(args.bank.glob("size_*.json")):
        with path.open(encoding="utf-8") as source:
            if source.read(42).startswith("version https://git-lfs.github.com/spec/"):
                parser.error(f"{path} is a Git LFS pointer. Hydrate the puzzle bank and retry.")
            source.seek(0)
            bank = json.load(source)
        n = bank["size"]
        if type(n) is not int or n not in range(4,10) or bank.get("schema_version") != 1:
            raise ValueError(f"Invalid bank: {path}")
        version = bank.get("curated_version","v1")
        for level in LEVELS:
            pool = bank["difficulties"].get(level,[])
            for p in rng.sample(pool,min(len(pool),args.per_category)):
                try:
                    records.append(record(p, n, level, version))
                except (KeyError, TypeError, ValueError) as error:
                    raise ValueError(f"{path}: {level}: {p.get('id', '(missing ID)')}: {error}") from error
    if not records:
        raise ValueError("No puzzles found; ensure Git LFS files are hydrated")
    if len({r[0] for r in records}) != len(records):
        raise ValueError("Duplicate puzzle IDs")
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("w",encoding="utf-8") as f:
        for i in range(0,len(records),100):
            rows = ",\n".join("("+",".join(map(quote,r))+")" for r in records[i:i+100])
            f.write("INSERT INTO puzzles(id,size,difficulty,clues,givens,solution) VALUES\n"+rows+"\nON CONFLICT(id) DO NOTHING;\n")
    print(f"Exported {len(records)} puzzles to {args.output}")

if __name__ == "__main__":
    main()
