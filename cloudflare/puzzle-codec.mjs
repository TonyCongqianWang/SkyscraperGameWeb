const hexBytes = Array.from({length: 256}, (_, byte) => byte.toString(16).padStart(2, "0"));

export function unpackPuzzle({size, difficulty, payload}) {
  const cells = size * size;
  const clueDigits = 4 * size;
  const digitBytes = Math.ceil((clueDigits + cells) / 2);
  if (payload.length !== digitBytes + Math.ceil(cells / 8)) {
    throw new Error("Invalid packed puzzle length");
  }

  // The clues and solution use high nibble first. The given mask starts on
  // the next byte boundary and uses the high bit for the first cell.
  let digits = "";
  for (let i = 0; i < digitBytes; i++) digits += hexBytes[payload[i]];
  const clues = digits.slice(0, clueDigits);
  const solution = digits.slice(clueDigits, clueDigits + cells);
  let givens = "";
  for (let i = 0; i < cells; i++) {
    const visible = payload[digitBytes + (i >> 3)] & (128 >> (i % 8));
    givens += visible ? solution[i] : "0";
  }
  return {size, difficulty, clues, givens, solution};
}
