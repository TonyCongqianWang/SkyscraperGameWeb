CREATE TABLE puzzles_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  size INTEGER NOT NULL CHECK(size BETWEEN 4 AND 9),
  difficulty TEXT NOT NULL CHECK(difficulty IN ('very_easy','easy','medium','hard','very_hard','extreme','extreme_1plus','extreme_2plus','extreme_3plus','extreme_4plus','extreme_5plus')),
  clues TEXT NOT NULL CHECK(length(clues)=4*size),
  givens TEXT NOT NULL CHECK(length(givens)=size*size),
  solution TEXT NOT NULL CHECK(length(solution)=size*size)
);
CREATE INDEX puzzles_v2_category ON puzzles_v2(size,difficulty,id);
