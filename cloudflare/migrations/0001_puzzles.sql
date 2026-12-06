CREATE TABLE IF NOT EXISTS puzzles (
  id TEXT PRIMARY KEY NOT NULL,
  size INTEGER NOT NULL CHECK(size BETWEEN 4 AND 9),
  difficulty TEXT NOT NULL CHECK(difficulty IN ('very_easy','easy','medium','hard','very_hard','extreme','extreme_plus','extreme_plus_plus')),
  clues TEXT NOT NULL CHECK(length(clues)=4*size),
  givens TEXT NOT NULL CHECK(length(givens)=size*size),
  solution TEXT NOT NULL CHECK(length(solution)=size*size)
);
CREATE INDEX IF NOT EXISTS puzzles_category ON puzzles(size,difficulty,id);
