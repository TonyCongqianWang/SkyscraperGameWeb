CREATE TABLE puzzles_v3 (
  size INTEGER NOT NULL CHECK(size BETWEEN 4 AND 9),
  difficulty TEXT NOT NULL,
  slot INTEGER NOT NULL CHECK(slot >= 1),
  payload BLOB NOT NULL CHECK(length(payload)=2*size+(size*size+1)/2+(size*size+7)/8),
  PRIMARY KEY (size,difficulty,slot)
) WITHOUT ROWID, STRICT;
