CREATE TABLE puzzles_v2 (
  size INTEGER NOT NULL CHECK(size BETWEEN 4 AND 9),
  difficulty TEXT NOT NULL CHECK(difficulty IN ('very_easy','easy','medium','hard','very_hard','extreme','extreme_1plus','extreme_2plus','extreme_3plus','extreme_4plus','extreme_5plus')),
  slot INTEGER NOT NULL CHECK(slot >= 1),
  id BLOB NOT NULL CHECK(length(id)=16),
  payload BLOB NOT NULL CHECK(length(payload)=2*size+(size*size+1)/2+(size*size+7)/8),
  PRIMARY KEY (size,difficulty,slot)
) WITHOUT ROWID, STRICT;
